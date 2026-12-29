import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { app } from 'electron';
import { mkdtempSync, rmdirSync, rmSync, statSync, watch, type FSWatcher } from 'node:fs';
import log from 'electron-log';
import type { Client, SFTPWrapper } from 'ssh2';
import { ConnectionManager, type HostConnectionConfig } from '@ssh-central/ssh-core';
import { SftpEngine, TransferManager, RateLimiter } from '@ssh-central/sftp';
import type {
  FsListResponse,
  Host,
  SftpEntry,
  SftpEvent,
  SftpFileEncoding,
  SftpOpenResult,
  TransferInfo,
} from '@ssh-central/ipc-contracts';
import { openWith } from './openers.js';
import { withErrorCode } from '@ssh-central/ipc-contracts';

export type SftpEventSink = (event: SftpEvent) => void;

interface ManagedSftp {
  client: Client;
  /** Schluessel der zugrundeliegenden Verbindung im ConnectionManager (fuer release). */
  connectionKey: string;
  /** Host-ID dieser SFTP-Session (fuer das Persistieren des letzten Verzeichnisses). */
  hostId: string;
  engine: SftpEngine;
  transfers: TransferManager;
  /** Zuletzt im SFTP-Fenster angezeigtes Remote-Verzeichnis. */
  lastPath: string;
  /** Home-Verzeichnis beim Oeffnen (nicht als "letzter Standort" speichern). */
  home: string;
}

interface EditSession {
  remotePath: string;
  /** Lokale Fassung; liegt allein in einem eigenen Ordner. */
  tempPath: string;
  managed: ManagedSftp;
  timer: NodeJS.Timeout | null;
  /** Zuletzt mit dem Server abgeglichener Stand der lokalen Datei (siehe `fileVersion`). */
  synced: string | undefined;
  /** Laufender Upload: je Datei hoechstens einer. */
  upload: Promise<void> | null;
  watcher: FSWatcher | null;
}

/**
 * Verwaltet SFTP-Sessions und Transfers. Pro Host wird eine eigene SFTP-Verbindung
 * geöffnet; Transfers laufen mit begrenzter Parallelität über die TransferManager-Queue.
 */
export class SftpService {
  private readonly connections = new ConnectionManager();
  private readonly handles = new Map<string, ManagedSftp>();
  /** Clients, an denen bereits ein 'close'-Listener haengt (einmal je Verbindung). */
  private readonly closeListeners = new Set<Client>();
  private concurrency = 3;
  /** Geteilte Rate-Limiter je Richtung: Obergrenze gilt gesamt fuers ganze SFTP-Subsystem. */
  private readonly uploadLimiter = new RateLimiter(0);
  private readonly downloadLimiter = new RateLimiter(0);

  /** Gelöschte Remote-Dateien (Temp->Remote) für Auto-Rückupload beim Speichern. */
  private readonly editSessions = new Set<EditSession>();
  /** Geschlossene Sessions, deren Verbindung noch fuer abschliessende Uploads gebraucht wird. */
  private readonly closing = new Set<ManagedSftp>();

  /** Setzt die maximale Anzahl paralleler Transfers für NEUE SFTP-Sessions. */
  setConcurrency(n: number): void {
    this.concurrency = n;
  }

  /** Setzt Gesamt-Bandbreiten-Obergrenzen in MB/s (0 = unbegrenzt). */
  setBandwidth(maxUploadMbps: number, maxDownloadMbps: number): void {
    this.uploadLimiter.setBytesPerSecond(mbToBytesPerSec(maxUploadMbps));
    this.downloadLimiter.setBytesPerSecond(mbToBytesPerSec(maxDownloadMbps));
  }

  constructor(
    private readonly getConfig: (hostId: string) => Promise<HostConnectionConfig>,
    private readonly emit: SftpEventSink,
    private readonly persistFingerprint: (hostId: string, fingerprint: string) => Promise<void>,
    private readonly persistLastSftpDir: (hostId: string, dir: string) => Promise<void>,
    private readonly getHost: (hostId: string) => Host | undefined,
  ) {}

  async open(hostId: string): Promise<SftpOpenResult> {
    const config = await this.getConfig(hostId);
    const connectionKey = `sftp:${hostId}`;
    const client = await this.connections.acquire(connectionKey, config);
    // Einmal je Verbindung den Schliess-Mechanismus beobachten, damit ein unerwartetes
    // Verbindungsende (Netzwerkabriss, Server-Close) die aktiven SFTP-Fenster melden kann.
    if (!this.closeListeners.has(client)) {
      this.closeListeners.add(client);
      client.on('close', () => this.handleConnectionClose(connectionKey));
    }
    let sftp: SFTPWrapper;
    try {
      sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
        client.sftp((err, handle) => (err ? reject(err) : resolve(handle)));
      });
    } catch (err) {
      // SFTP-Subsystem nicht verfuegbar: Referenz freigeben, sonst bleibt die Verbindung
      // fuer immer offen (refcount-Leak).
      this.connections.release(connectionKey);
      throw err;
    }

    // Home des angemeldeten Users (viele Server erlauben kein "/"-Listing). Fallback "/",
    // wenn realpath fehlschlägt - darf das Öffnen nicht blockieren. Parallel zum TOFU-Persist.
    const fingerprint = this.connections.getFingerprint(connectionKey);
    const [home] = await Promise.all([
      new Promise<string>((resolve) => {
        sftp.realpath('.', (err, path) => resolve(err || !path ? '/' : path));
      }),
      fingerprint ? this.persistFingerprint(hostId, fingerprint) : Promise.resolve(),
    ]);

    const host = this.getHost(hostId);
    const handle = randomUUID();
    const engine = new SftpEngine(sftp);
    const transfers = new TransferManager(sftp, this.concurrency, 32, this.uploadLimiter, this.downloadLimiter);
    this.handles.set(handle, {
      client,
      connectionKey,
      hostId,
      engine,
      transfers,
      lastPath: home,
      home,
    });
    return {
      handle,
      home,
      startMode: host?.sftpStartMode ?? 'ask',
      bookmarks: host?.sftpBookmarks ?? [],
      lastSftpDir: host?.lastSftpDir,
    };
  }

  async list(handle: string, path: string, trackLastPath = true): Promise<FsListResponse> {
    const managed = this.require(handle);
    const entries = await managed.engine.list(path);
    // Zuletzt angezeigtes Verzeichnis merken (fuer "letzter Standort" beim Schliessen).
    // Plugin-Aufrufe setzen `trackLastPath = false`, damit Tool-Zugriffe den UI-Standort
    // nicht ueberschreiben.
    if (trackLastPath) {
      managed.lastPath = path;
    }
    return { path, entries };
  }

  async mkdir(handle: string, path: string): Promise<void> {
    await this.require(handle).engine.mkdir(path);
  }

  async rename(handle: string, oldPath: string, newPath: string): Promise<void> {
    await this.require(handle).engine.rename(oldPath, newPath);
  }

  async remove(handle: string, path: string, isDirectory: boolean, recursive = false): Promise<void> {
    const engine = this.require(handle).engine;
    if (!isDirectory) {
      await engine.removeFile(path);
      return;
    }
    if (!recursive) {
      await engine.removeDirectory(path);
      return;
    }
    await removeDirectoryTree(engine, path);
  }

  /** Metadaten eines Remote-Pfads (Groesse, Typ, Rechte, mtime). */
  async stat(handle: string, path: string): Promise<SftpEntry> {
    const stats = await this.require(handle).engine.stat(path);
    return {
      name: path.split('/').filter(Boolean).pop() ?? path,
      path,
      isDirectory: stats.isDirectory(),
      size: stats.size,
      mode: stats.mode,
      modifiedAt: stats.mtime * 1000,
    };
  }

  /** Liest eine Remote-Datei (utf8 oder base64). */
  async readFile(handle: string, path: string, encoding: SftpFileEncoding = 'utf8'): Promise<string> {
    return this.require(handle).engine.readFile(path, encoding);
  }

  /** Schreibt eine Remote-Datei (utf8 oder base64). */
  async writeFile(handle: string, path: string, data: string, encoding: SftpFileEncoding = 'utf8'): Promise<void> {
    await this.require(handle).engine.writeFile(path, data, encoding);
  }

  upload(handle: string, localPath: string, remotePath: string): TransferInfo {
    const managed = this.require(handle);
    return managed.transfers.enqueue('upload', localPath, remotePath, {
      onUpdate: (transfer) => this.emit({ type: 'transferProgress', transfer }),
    });
  }

  download(handle: string, localPath: string, remotePath: string): TransferInfo {
    const managed = this.require(handle);
    return managed.transfers.enqueue('download', localPath, remotePath, {
      onUpdate: (transfer) => this.emit({ type: 'transferProgress', transfer }),
    });
  }

  cancel(id: string): void {
    for (const managed of this.handles.values()) {
      managed.transfers.cancel(id);
    }
  }

  /** Laufen oder warten Transfers? Fertige entfernt der TransferManager selbst aus `all`. */
  hasActiveTransfers(): boolean {
    return [...this.handles.values()].some((managed) => managed.transfers.all.length > 0);
  }

  /**
   * Meldet vorab die Gesamtzahl und Gesamtgroesse der Dateien eines Batches an alle Fenster,
   * damit die aggregierte Fortschritts-Anzeige "fertig / gesamt" und die Bytes korrekt zeigen
   * kann, bevor die einzelnen Transfers (mit Luecken) eintreffen.
   */
  setBatchTotal(total: number, totalBytes: number): void {
    this.emit({ type: 'transferBatchTotal', total, totalBytes });
  }

  /** Schließt eine einzelne SFTP-Session (z.B. wenn das SFTP-Fenster geschlossen wird). */
  close(handle: string): void {
    const managed = this.handles.get(handle);
    if (!managed) {
      return;
    }
    managed.transfers.cancelAll();
    this.handles.delete(handle);
    // Zuletzt verwendetes Verzeichnis am Host festhalten -> beim naechsten Connect kann
    // "letzter Standort" angeboten werden. Das Home-Startverzeichnis bewusst NICHT
    // speichern (sonst erscheint es im Chooser doppelt und ueberschreibt eine sinnvolle
    // Erinnerung). Fire-and-forget: Fehlermeldung waere irrelevant.
    if (managed.lastPath && managed.lastPath !== managed.home) {
      void this.persistLastSftpDir(managed.hostId, managed.lastPath);
    }
    // Referenz freigeben statt den Client hart zu beenden: bei zwei SFTP-Fenstern zum
    // gleichen Host teilen sich beide eine Verbindung (Multiplexing) - ein `client.end()`
    // hier haette auch die andere Session gekappt. release() beendet sie erst, wenn
    // niemand mehr sie nutzt.
    const edits = [...this.editSessions].filter((session) => session.managed === managed);
    if (edits.length === 0) {
      this.connections.release(managed.connectionKey);
      return;
    }
    // Gespeicherte Aenderungen erst noch hochladen, dann freigeben.
    this.closing.add(managed);
    void Promise.all(edits.map((session) => this.finishEdit(session))).then(() => this.releaseClosing(managed));
  }

  /** Gibt die Verbindung einer geschlossenen Session genau einmal frei. */
  private releaseClosing(managed: ManagedSftp): void {
    if (this.closing.delete(managed)) {
      this.connections.release(managed.connectionKey);
    }
  }

  /** Lädt eine Remote-Datei in einen Temp-Ordner, öffnet sie und lädt bei Speicherung zurück. */
  async openRemoteFile(handle: string, remotePath: string, openerId: string): Promise<void> {
    const managed = this.require(handle);
    const tempDir = mkdtempSync(path.join(app.getPath('temp'), 'sshcentral-'));
    const name = path.basename(remotePath);
    const tempPath = path.join(tempDir, name);
    try {
      await managed.engine.fastGet(remotePath, tempPath);
      // Waehrend des Herunterladens geschlossen? Dann raeumt sonst niemand mehr auf.
      this.require(handle);
    } catch (err) {
      removeTempDir(tempDir, true);
      throw err;
    }

    // Temp-Datei überwachen -> bei Speicherung automatisch auf den Server zurückladen.
    const session: EditSession = {
      remotePath,
      tempPath,
      managed,
      timer: null,
      synced: fileVersion(tempPath),
      upload: null,
      watcher: null,
    };
    this.editSessions.add(session);
    try {
      // Den Ordner statt der Datei: viele Editoren ersetzen die Datei beim Speichern, ein
      // Watcher auf der Datei haengt danach an der alten.
      session.watcher = watch(tempDir, (_event, filename) => {
        if (filename !== null && filename !== name) {
          return;
        }
        if (session.timer) {
          clearTimeout(session.timer);
        }
        session.timer = setTimeout(() => {
          void this.pushEdit(session);
        }, 800);
      });
      session.watcher.on('error', (err) => log.warn('[sftp] Datei-ueberwachung abgebrochen:', err));
    } catch (err) {
      log.warn('[sftp] Datei-ueberwachung nicht verfuegbar:', err);
    }

    await openWith(tempPath, openerId);
  }

  /** Erstellt eine leere Datei remote. */
  async createFile(handle: string, path: string): Promise<void> {
    await this.require(handle).engine.createFile(path);
  }

  /** Laedt ungesicherte Aenderungen hoch; ein laufender Upload nimmt spaetere Aenderungen mit. */
  private pushEdit(session: EditSession): Promise<void> {
    session.upload ??= this.uploadChanges(session).finally(() => {
      session.upload = null;
    });
    return session.upload;
  }

  private async uploadChanges(session: EditSession): Promise<void> {
    const { remotePath, tempPath, managed } = session;
    while (this.editSessions.has(session)) {
      const version = fileVersion(tempPath);
      // Unveraendert, oder die Datei fehlt gerade (Umbenennen beim Speichern).
      if (!version || version === session.synced) {
        return;
      }
      try {
        await managed.engine.fastPut(tempPath, remotePath);
        session.synced = version;
        log.info(`[sftp] Datei zurueckgeladen: ${remotePath}`);
      } catch (err) {
        // Inzwischen neu gespeichert: der naechste Durchlauf laedt den neuen Stand.
        if (fileVersion(tempPath) !== version) {
          continue;
        }
        log.error(`[sftp] Zurueckladen fehlgeschlagen: ${remotePath}`, err);
        // Nach einem Abbruch (abandonEdit) ist der Fehler schon gemeldet.
        if (this.editSessions.has(session)) {
          this.emit({ type: 'remoteEditFailed', remotePath, localPath: tempPath, error: (err as Error).message });
        }
        return;
      }
    }
  }

  private stopWatching(session: EditSession): void {
    if (session.timer) {
      clearTimeout(session.timer);
    }
    session.watcher?.close();
  }

  /** Regulaeres Ende: letzte Aenderung hochladen, dann aufraeumen. */
  private async finishEdit(session: EditSession): Promise<void> {
    this.stopWatching(session);
    await this.pushEdit(session);
    if (this.editSessions.delete(session)) {
      discardTempFile(session);
    }
  }

  /** Ende ohne Verbindung: nichts mehr hochladen, eine offene Aenderung melden und behalten. */
  private abandonEdit(session: EditSession): void {
    this.stopWatching(session);
    this.editSessions.delete(session);
    if (!discardTempFile(session)) {
      log.warn(`[sftp] Aenderung nicht hochgeladen: ${session.remotePath}`);
      this.emit({ type: 'remoteEditFailed', remotePath: session.remotePath, localPath: session.tempPath });
    }
  }

  /**
   * Schließt die SFTP-Verbindung zu einem Host (z.B. nach einer Credential-Aenderung),
   * damit die naechste Verbindung die neuen Username/Passwort verwendet.
   */
  invalidateHost(hostId: string): void {
    this.connections.closeConnection(`sftp:${hostId}`);
  }

  /** Schließt alle SFTP-Sessions (App-Quit / Vault-Lock). */
  async dispose(): Promise<void> {
    for (const session of this.editSessions) {
      this.abandonEdit(session);
    }
    // disposeAll() verwirft alle Referenzen: danach nicht noch einmal freigeben.
    this.closing.clear();
    for (const managed of this.handles.values()) {
      managed.transfers.cancelAll();
    }
    await this.connections.disposeAll();
    this.handles.clear();
  }

  /**
   * Behandelt das physische Ende einer SFTP-Verbindung (netto nicht durch ein Fenster
   * ausgeloest): Räumt die betroffenen (jetzt unbrauchbaren) Handles auf und meldet
   * `connectionClosed` an alle Fenster. Wird die Verbindung regulär durch das Schließen
   * des letzten Fensters beendet, sind keine Handles mehr vorhanden -> kein Event.
   */
  private handleConnectionClose(connectionKey: string): void {
    for (const session of this.editSessions) {
      if (session.managed.connectionKey === connectionKey) {
        this.abandonEdit(session);
      }
    }
    for (const managed of this.closing) {
      if (managed.connectionKey === connectionKey) {
        this.releaseClosing(managed);
      }
    }
    const dangling = [...this.handles.values()].filter((m) => m.connectionKey === connectionKey);
    if (dangling.length === 0) {
      return;
    }
    const hostId = dangling[0]!.hostId;
    for (const m of dangling) {
      m.transfers.cancelAll();
    }
    for (const [handle, m] of this.handles) {
      if (m.connectionKey === connectionKey) {
        this.handles.delete(handle);
      }
    }
    this.emit({ type: 'connectionClosed', hostId });
  }

  private require(handle: string): ManagedSftp {
    const managed = this.handles.get(handle);
    if (!managed) {
      throw new Error(withErrorCode('SFTP-Session nicht gefunden oder abgelaufen.', 'sftp.sessionMissing'));
    }
    return managed;
  }
}

/** Kennung des aktuellen Dateistands; undefined, wenn die Datei (gerade) nicht lesbar ist. */
function fileVersion(filePath: string): string | undefined {
  try {
    const { ino, size, mtimeMs } = statSync(filePath);
    return `${ino}:${size}:${mtimeMs}`;
  } catch {
    return undefined;
  }
}

/** Loescht den Ordner einer lokalen Fassung. false (und nichts geloescht), wenn sie nicht hochgeladen ist. */
function discardTempFile(session: EditSession): boolean {
  const version = fileVersion(session.tempPath);
  if (version && version !== session.synced) {
    return false;
  }
  // Fehlt die Datei, nur einen leeren Ordner loeschen: daneben kann ein gerade gespeicherter Stand liegen.
  removeTempDir(path.dirname(session.tempPath), version !== undefined);
  return true;
}

function removeTempDir(dir: string, recursive: boolean): void {
  try {
    if (recursive) {
      rmSync(dir, { recursive: true, force: true });
    } else {
      rmdirSync(dir);
    }
  } catch (err) {
    log.warn('[sftp] Temp-Ordner nicht geloescht:', err);
  }
}

/** Loescht ein Remote-Verzeichnis rekursiv (Dateien zuerst, dann Verzeichnisse von innen nach aussen). */
async function removeDirectoryTree(engine: SftpEngine, path: string): Promise<void> {
  const entries = await engine.list(path);
  for (const entry of entries) {
    if (entry.name === '.' || entry.name === '..') {
      continue;
    }
    if (entry.isDirectory) {
      await removeDirectoryTree(engine, entry.path);
    } else {
      await engine.removeFile(entry.path);
    }
  }
  await engine.removeDirectory(path);
}

/** MB/s (dezimal, wie von der Setting dokumentiert) -> Bytes/Sekunde (1024er). */
function mbToBytesPerSec(mbps: number): number {
  return Math.max(0, mbps) * 1024 * 1024;
}
