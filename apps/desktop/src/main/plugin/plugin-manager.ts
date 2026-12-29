import { createRequire } from 'node:module';
import { promises as fs, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, join, dirname } from 'node:path';
import log from 'electron-log';
import {
  isPluginPermission,
  PLUGIN_OPTIONS_DEFAULTS,
  type CommandRunResult,
  type Host,
  type PluginDialogRequest,
  type PluginInfo,
  type PluginIpcInvokeResponse,
  type PluginLogEntry,
  type PluginLogLevel,
  type PluginOptions,
  type PluginOptionsPatch,
  type PluginPermission,
  type PluginTabData,
  type SessionInfo,
  type SftpEntry,
  type SftpFileEncoding,
  type UserSettingsValues,
  type VaultSettingsValues,
  withErrorCode,
} from '@ssh-central/ipc-contracts';
import type { HostConnectionConfig } from '@ssh-central/ssh-core';
import { electronSafeStorage, isInsecureStorageBackend } from '../services/safe-storage.js';
import { removePath, writeFileAtomic } from './fs-retry.js';
import { extractZip } from './unzip.js';
import { assertPluginId, isValidPluginId, resolvePluginDir, resolvePluginEntry } from './plugin-id.js';
import {
  discardTypedInput,
  formatCommandLine,
  formatSessionNotice,
  primeShellSession,
  runShellCommand,
  type ShellSessionChannel,
} from './shell-session.js';
import {
  findPluginDir,
  readValidatedManifest,
  writeManifestEnabled,
  type ValidatedManifest,
} from './plugin-manifest.js';
import {
  beginSwap,
  carryOverData,
  commitSwap,
  discardBackups,
  entryExists,
  recoverSwaps,
  removeStaleStaging,
  undoSwap,
  type PluginRights,
  type PluginSwap,
} from './plugin-swap.js';
import { isSameRepo } from './plugin-repo.js';
import { PluginSourceStore } from './plugin-sources.js';
import { purgeRequireCache } from './require-cache.js';
import { SerialQueue } from './serial-queue.js';
import type {
  ConnectionConfigMiddleware,
  DialogKind,
  IpcSenderInfo,
  LoadedPlugin,
  PluginApi,
  PluginEventListener,
  PluginModule,
  TabDataProvider,
  TabFocusListener,
} from './types.js';

const requireShim = createRequire(join(process.cwd(), 'plugin-noop.js'));

/** Von der App in den PluginManager injizierte Faehigkeiten (Services + Bridge). */
export interface PluginServices {
  hosts: () => Host[];
  /** Read-only Zugriff auf die geräteweiten UserSettings (Permission 'settings'). */
  getUserSettings(): UserSettingsValues;
  /** Read-only Zugriff auf die VaultSettings der aktiven .kdbx (Permission 'settings'). */
  getVaultSettings(): VaultSettingsValues;
  openTerminal(hostId: string, command?: string): Promise<{ sessionId: string }>;
  writeTerminal(sessionId: string, data: string): Promise<void>;
  resizeTerminal(sessionId: string, cols: number, rows: number): Promise<void>;
  closeTerminal(sessionId: string): Promise<void>;
  /** Abonniert eingehende Terminal-Daten einer Session (Unsubscribe-Funktion). */
  onTerminalData(sessionId: string, listener: (chunk: string) => void): () => void;
  /** Abonniert das Ende einer Terminal-Session (Unsubscribe-Funktion). */
  onTerminalClose(sessionId: string, listener: (err?: Error) => void): () => void;
  /** Laesst Tastatureingaben aus dem Terminal-Fenster zur Session durch oder sperrt sie. */
  setTerminalInput(sessionId: string, isAllowed: boolean): void;
  /** true, wenn seit dem letzten Aufruf im Terminal-Fenster getippt wurde. */
  takeTerminalInputFlag(sessionId: string): boolean;
  /** Schreibt Text nur in die Anzeige der Session, nicht an den Host. */
  showInTerminal(sessionId: string, text: string): void;
  /** Verwirft die bisherige Ausgabe, die ein spaeter geoeffnetes Fenster sonst wiederholt. */
  clearTerminalReplay(sessionId: string): void;
  /** Aktuell offene SSH-Sessions. */
  listSessions(): SessionInfo[];
  /** Fuehrt ein nicht-interaktives Kommando auf einem Host aus (Output + Exit-Code). */
  exec(hostId: string, command: string, timeoutMs?: number, stdin?: string): Promise<CommandRunResult>;
  sftpTransfer(
    direction: 'upload' | 'download',
    hostId: string,
    localPath: string,
    remotePath: string,
  ): Promise<{ id: string }>;
  sftpCancel(id: string): Promise<void>;
  sftpList(hostId: string, path: string): Promise<SftpEntry[]>;
  sftpStat(hostId: string, path: string): Promise<SftpEntry>;
  sftpMkdir(hostId: string, path: string): Promise<void>;
  sftpRename(hostId: string, oldPath: string, newPath: string): Promise<void>;
  sftpRemove(hostId: string, path: string, recursive: boolean): Promise<void>;
  sftpReadFile(hostId: string, path: string, encoding: SftpFileEncoding): Promise<string>;
  sftpWriteFile(hostId: string, path: string, data: string, encoding: SftpFileEncoding): Promise<void>;
  openWindow(url: string, opts?: { title?: string; width?: number; height?: number }): Promise<{ id: string }>;
  closeWindow(id: string): Promise<void>;
  /** Oeffnet ein Terminal-Fenster fuer eine geteilte Session (gleiche Session wie api.terminal). */
  openTerminalWindow(hostId: string, command?: string): Promise<{ id: string; sessionId: string }>;
  /** Zeigt eine bestehende Session in einem Fenster; ein schon offenes Fenster wird wiederverwendet. */
  attachTerminalWindow(hostId: string, sessionId: string, shouldFocus: boolean): Promise<{ id: string }>;
  /** Oeffnet ein SFTP-Fenster (Dateimanager) fuer den Host. */
  openSftpWindow(hostId: string): Promise<{ id: string }>;
  dialog(request: Omit<PluginDialogRequest, 'plugin'>, plugin: string): Promise<string | boolean | null>;
  emitToUi(push: { plugin: string; channel: string; payload: unknown }): void;
}

/** Persistente Shell-Session eines Plugins (`api.ssh.openSession`). */
interface ShellSessionEntry {
  plugin: string;
  hostId: string;
  queue: Promise<unknown>;
  /** Der Hinweis zur Session steht schon in der Anzeige. */
  isIntroduced?: boolean;
}

const IPC_PREFIX = 'plugin:';

/** Hoechstdauer fuer Plugin-Hooks/IPC-Handler, damit ein haengendes Plugin die App nicht blockiert. */
const HOOK_TIMEOUT_MS = 10_000;

/** Default- und Maximal-Timeout fuer `api.ssh.exec` (Kommandos auf Remote-Hosts). */
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const MAX_EXEC_TIMEOUT_MS = 600_000;

/**
 * Zustimmung eines Benutzers fuer ein Plugin. Gespeichert wird die zum Zeitpunkt der Zustimmung
 * vom Manifest angeforderte Berechtigungs-Menge. Weicht sie nach einem Update ab (neue
 * Berechtigung), gilt die Zustimmung als erloschen und der Code wird nicht mehr geladen.
 */
interface PluginConsent {
  requested: PluginPermission[];
}

/** Die neue Version liess sich nicht laden und gilt als nicht installiert. */
export class PluginLoadError extends Error {
  constructor(name: string, cause: unknown) {
    super(
      withErrorCode(
        `Plugin "${name}" konnte nicht geladen werden. Es gilt wieder der vorherige Stand.`,
        'plugin.loadFailed',
        { name },
      ),
      { cause },
    );
    this.name = 'PluginLoadError';
  }
}

/** Installierter Stand, gegen den eine vorbereitete Installation geprueft wurde. */
export interface InstalledPlugin {
  version: string;
  repo: string | null;
  requestedPermissions: PluginPermission[];
  approved: boolean;
}

export interface PluginInstallOptions {
  /**
   * Umgang mit der Code-Freigabe: `keep` (Standard) behaelt sie, solange keine Rechte hinzukommen;
   * `extend` nimmt neue Rechte in eine bestehende Freigabe auf; `grant` gibt den Code frei.
   */
  approval?: 'keep' | 'extend' | 'grant';
  /** Aktiviert das Plugin auch dann, wenn es vorher deaktiviert war. */
  enable?: boolean;
  /**
   * Quelle, die mit dieser Installation gepinnt wird. Stammt der Bestand nicht nachweislich von
   * dort, uebernimmt die neue Version weder erteilte Rechte noch Optionen.
   */
  repo?: string;
  /** Letzte Pruefung unmittelbar vor dem Austausch; ein Fehler bricht ohne Aenderung ab. */
  verify?: (manifest: ValidatedManifest, installed: InstalledPlugin | null) => void;
}

interface StagedInstall {
  manifest: ValidatedManifest;
  /** Bisheriger Stand oder `null`, wenn keiner da oder sein Manifest unlesbar ist. */
  previous: (ValidatedManifest & InstalledPlugin) | null;
  target: string;
  stagedDir: string;
  options: PluginInstallOptions;
}

/** Verwaltet Plugins: Laden, Hooks, Events, Tabs, IPC-Bridge, Dialoge, Secrets, Persistenz, Berechtigungen, Host-Faehigkeiten. */
export class PluginManager {
  private loaded: LoadedPlugin[] = [];
  private configMiddlewares: { name: string; handler: ConnectionConfigMiddleware }[] = [];
  private eventListeners: { name: string; fn: PluginEventListener }[] = [];
  private tabProviders = new Map<string, { provider: TabDataProvider; url?: string }>();
  private tabFocusListeners = new Map<string, TabFocusListener>();
  private ipcHandlers = new Map<string, (req: unknown, sender: IpcSenderInfo) => Promise<unknown>>();
  private ipcListeners = new Map<string, (req: unknown, sender: IpcSenderInfo) => void>();
  private permissionListeners = new Map<string, (perms: PluginPermission[]) => void>();
  private logs: PluginLogEntry[] = [];
  private readonly LOG_LIMIT = 500;
  /**
   * Test-Hook fuer Electron safeStorage:
   * - `null`      = Produktion (electron.safeStorage wird lazy geladen)
   * - `undefined` = Keystore ausdruecklich NICHT verfuegbar (Tests/headless)
   * - Objekt      = injizierter Mock
   */
  private safeStorageOverride: Electron.SafeStorage | undefined | null = null;

  // --- In-Memory-Caches: entfernen wiederholte Datei-Zugriffe aus dem heissen Pfad. ---
  /** Storage (Plugin-Daten) je Plugin, lazy vom Disk geladen, write-through. */
  private storageCache = new Map<string, Record<string, string>>();
  /** Secrets (CIPHERTEXT, niemals Klartext) je Plugin, lazy vom Disk geladen. */
  private secretCache = new Map<string, Record<string, string>>();
  /** Berechtigungen: einmalig vom Disk gelesen, danach rein im Speicher. */
  private permissionsCache: Record<string, PluginPermission[]> | null = null;
  /** Zusagen (Freigaben) je Plugin, einmalig vom Disk gelesen. */
  private consentCache: Record<string, PluginConsent> | null = null;
  /** Optionen je Plugin, einmalig vom Disk gelesen. */
  private optionsCache: Record<string, PluginOptions> | null = null;
  /** Laufende Zustimmungs-Dialoge je `name:permission` (verhindert parallele Doppel-Dialoge). */
  private pendingPermissionPrompts = new Map<string, Promise<boolean>>();
  /** Persistente Shell-Sessions der Plugins (`api.ssh.openSession`) inkl. Serialisierungs-Queue. */
  private shellSessions = new Map<string, ShellSessionEntry>();

  private readonly sources: PluginSourceStore;
  /** Laden, Installieren, Entfernen und Umschalten laufen nie gleichzeitig. */
  private readonly lifecycle = new SerialQueue();
  /** Storage- und Secret-Zugriffe je Plugin; der Austausch des Ordners reiht sich hier ein. */
  private readonly storageQueue = new SerialQueue();
  /** Sicherungen, deren neue Version in diesem Prozess erfolgreich geladen wurde. */
  private readonly committedSwaps = new Set<string>();
  /** Steigt mit jedem Austausch: aeltere Instanzen verlieren damit den Zugriff auf die Daten. */
  private readonly dataEpochs = new Map<string, number>();
  /** Verwaltungsdateien: gleichzeitige Schreibvorgaenge teilen sich sonst eine tmp-Datei. */
  private readonly fileQueue = new SerialQueue();

  constructor(
    private readonly pluginsDir: string,
    private readonly services: PluginServices,
  ) {
    this.sources = new PluginSourceStore(pluginsDir);
  }

  list(): PluginInfo[] {
    return this.loaded.map((p) => ({
      name: p.name,
      version: p.version,
      description: p.description,
      enabled: p.enabled,
      tabs: p.tabs,
      hasUi: p.hasUi,
      permissions: this.permissionsFor(p.name),
      requestedPermissions: [...p.requestedPermissions],
      approved: p.approved,
      options: this.optionsFor(p.name),
      repo: this.sources.get(p.name) ?? p.manifestRepo,
    }));
  }

  /** Plugin-Logs abrufen (optional gefiltert nach Plugin-ID). */
  getLogs(plugin?: string): PluginLogEntry[] {
    return plugin ? this.logs.filter((l) => l.plugin === plugin) : [...this.logs];
  }

  loadAll(): Promise<void> {
    return this.exclusive(() => this.loadAllPlugins());
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    return this.lifecycle.run('plugins', task);
  }

  private async loadAllPlugins(): Promise<void> {
    this.reset();
    await fs.mkdir(this.pluginsDir, { recursive: true });
    // Eine zuvor gesperrte Sicherung kann inzwischen verfuegbar sein.
    const { blocked } = await this.recoverPlugins();
    const entries = await fs.readdir(this.pluginsDir, { withFileTypes: true });
    await this.migrateLegacyConsent(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && !blocked.has(entry.name)) {
        await this.loadDir(join(this.pluginsDir, entry.name));
      }
    }
  }

  /**
   * Installiert ein Plugin aus einem ZIP-Archiv.
   *
   * Ablauf (alles Externe wird VOR jeder destruktiven Operation validiert):
   * 1. ZIP in ein verstecktes Staging-Verzeichnis unterhalb von `pluginsDir` entpacken.
   * 2. Manifest lesen + jedes Feld validieren (ID-Format, Pfad-Containment fuer main/ui).
   * 3. Plugin-Ordner in ein zweites Staging-Verzeichnis kopieren.
   * 4. Laufende Version beenden, Bestand beiseite legen (rename), Staging an die Zielstelle.
   * 5. Neue Version laden; bei Fehler wird der alte Stand zurueckgeholt und wieder geladen.
   *    Erst nach Erfolg wird die Sicherung geloescht.
   *
   * Damit kann eine ungueltige oder fehlschlagende Installation weder das Ziel verlassen
   * noch eine vorhandene Installation beschaedigen.
   */
  installFromZip(zipPath: string): Promise<void> {
    return this.installPackage(zipPath);
  }

  /** Gemeinsamer Installationsweg fuer manuelle ZIPs und geladene Pakete (Pfad oder Inhalt). */
  async installPackage(source: string | Buffer, options: PluginInstallOptions = {}): Promise<void> {
    await this.withUnpacked(source, async (unpackedDir, manifest) => {
      const stagedDir = join(this.pluginsDir, `.staged-${randomUUID()}`);
      try {
        await fs.cp(unpackedDir, stagedDir, { recursive: true });
        await this.exclusive(() => this.installStaged(manifest, stagedDir, options));
      } finally {
        await removePath(stagedDir).catch(() => {});
      }
    });
  }

  /** Prueft ein Paket und liefert sein Manifest, ohne Plugin-Code auszufuehren. */
  inspectPackage(source: Buffer): Promise<ValidatedManifest> {
    return this.withUnpacked(source, async (_dir, manifest) => manifest);
  }

  /**
   * Raeumt Reste abgebrochener Installationen auf. Nur beim App-Start, vor `loadAll()`.
   * Wirft nie: Aufraeumen darf den Start nicht verhindern.
   */
  recoverInterruptedInstalls(): Promise<void> {
    return this.exclusive(async () => {
      try {
        await removeStaleStaging(this.pluginsDir);
        await this.recoverPlugins();
      } catch (err) {
        log.error('[plugins] Aufraeumen nach abgebrochener Installation fehlgeschlagen:', err);
      }
    });
  }

  private async recoverPlugins(): ReturnType<typeof recoverSwaps> {
    const result = await recoverSwaps(
      this.pluginsDir,
      (name, rights) => this.restoreRights(name, rights),
      this.committedSwaps,
    );
    for (const name of result.restored) {
      purgeRequireCache(resolvePluginDir(this.pluginsDir, name), requireShim.cache);
    }
    return result;
  }

  private async withUnpacked<T>(
    source: string | Buffer,
    task: (unpackedDir: string, manifest: ValidatedManifest) => Promise<T>,
  ): Promise<T> {
    await fs.mkdir(this.pluginsDir, { recursive: true });
    const workDir = join(this.pluginsDir, `.install-${randomUUID()}`);
    try {
      await extractZip(source, workDir);
      const unpackedDir = await findPluginDir(workDir);
      const manifest = await readValidatedManifest(unpackedDir);
      if (!manifest) {
        throw new Error(
          withErrorCode('Kein gueltiges Plugin-Manifest (package.json) im Archiv gefunden.', 'plugin.invalidArchive'),
        );
      }
      if (manifest.isEsModule) {
        // Node kann ES-Module nicht neu laden: nach einem Update liefe der alte Code weiter.
        throw new Error(
          withErrorCode(
            'Plugins muessen CommonJS sein (main als .cjs oder ohne "type": "module").',
            'plugin.notCommonJs',
          ),
        );
      }
      return await task(unpackedDir, manifest);
    } finally {
      await removePath(workDir).catch(() => {});
    }
  }

  private async installStaged(
    manifest: ValidatedManifest,
    stagedDir: string,
    options: PluginInstallOptions,
  ): Promise<void> {
    const { name } = manifest;
    // Zielpfad entsteht AUSSCHLIESSLICH aus der validierten ID (kein Rohtext aus dem ZIP).
    const target = resolvePluginDir(this.pluginsDir, name);
    const { restored, blocked } = await this.recoverPlugins();
    if (blocked.has(name)) {
      throw new PluginLoadError(name, new Error('Die Sicherung der vorherigen Version ist noch gesperrt.'));
    }
    if (restored.includes(name)) await this.loadDir(target);
    const previous = await this.readInstalled(target);
    options.verify?.(manifest, previous);
    const enabled = options.enable ? true : (previous?.enabled ?? manifest.enabled);
    if (enabled !== manifest.enabled) {
      await writeManifestEnabled(stagedDir, enabled);
    }
    const position = this.loaded.findIndex((plugin) => plugin.name === name);
    // `dispose` darf noch speichern: diese Zugriffe stehen vor dem Austausch in der Queue.
    this.unloadPlugin(name);
    try {
      await this.storageQueue.run(name, () => this.swapAndLoad({ manifest, previous, target, stagedDir, options }));
    } finally {
      this.restorePosition(name, position);
    }
  }

  private async readInstalled(target: string): Promise<StagedInstall['previous']> {
    const manifest = await readValidatedManifest(target).catch(() => null);
    return (
      manifest && {
        ...manifest,
        repo: this.sources.get(manifest.name) ?? manifest.repo,
        approved: this.hasConsent(manifest.name, manifest.requestedPermissions),
      }
    );
  }

  private async swapAndLoad({ manifest, previous, target, stagedDir, options }: StagedInstall): Promise<void> {
    const { name } = manifest;
    const rights = await this.snapshotRights(name);
    let swap: PluginSwap;
    try {
      await carryOverData(target, stagedDir);
      swap = await beginSwap(this.pluginsDir, name, stagedDir, rights);
    } catch (err) {
      if (await entryExists(target)) await this.loadDir(target);
      throw err;
    }
    try {
      purgeRequireCache(target, requireShim.cache);
      await this.transferRights({ manifest, previous, options });
      if (options.repo) await this.sources.set(name, options.repo);
      const { failure } = await this.loadDir(target);
      if (failure !== undefined) throw failure;
    } catch (err) {
      await this.rollBack(swap);
      throw new PluginLoadError(name, err);
    }
    this.committedSwaps.add(swap.backupDir);
    await commitSwap(swap).catch((err) => log.error(`[plugins] Abschluss von "${name}" fehlgeschlagen:`, err));
  }

  /** Stellt den Stand vor dem Austausch wieder her. Rechte zuerst: sie duerfen nie an v2 haengen bleiben. */
  private async rollBack(swap: PluginSwap): Promise<void> {
    const { target, record } = swap;
    // Bereits eingereihte Storage-Zugriffe der gescheiterten Version verfallen.
    this.unloadPlugin(record.name, 'revoked');
    purgeRequireCache(target, requireShim.cache);
    try {
      await this.restoreRights(record.name, record.rights);
      await undoSwap(swap);
    } catch (err) {
      log.error(`[plugins] Rollback von "${record.name}" unvollstaendig, die Sicherung bleibt erhalten:`, err);
      return;
    }
    if (record.hadPrevious) await this.loadDir(target);
  }

  /**
   * Uebertraegt Freigabe und erteilte Rechte auf die neue Version, bevor ihr Code laeuft.
   * Weniger angefragte Rechte lassen eine Freigabe bestehen, zusaetzliche nur mit Zustimmung.
   */
  private async transferRights({
    manifest,
    previous,
    options: { approval = 'keep', repo },
  }: Pick<StagedInstall, 'manifest' | 'previous' | 'options'>): Promise<void> {
    const { name, requestedPermissions: requested } = manifest;
    const wasApproved = previous?.approved ?? false;
    const isReduced = previous !== null && requested.every((p) => previous.requestedPermissions.includes(p));
    const isForeign = !previous || (repo !== undefined && !(previous.repo && isSameRepo(previous.repo, repo)));
    if (isForeign) {
      await this.revokeAllPermissions(name);
      await this.revokeOptions(name);
    }

    if (approval === 'grant' || (wasApproved && (isReduced || approval === 'extend'))) {
      await this.writeConsent({ ...this.readConsent(), [name]: { requested: [...requested] } });
    } else if (!wasApproved && this.hasConsent(name, requested)) {
      // Eine alte Zustimmung passt zufaellig wieder; nicht freigegeben bleibt nicht freigegeben.
      await this.revokeApproval(name);
      await this.revokeAllPermissions(name);
    }

    const dropped = previous?.requestedPermissions.filter((p) => !requested.includes(p)) ?? [];
    const granted = this.permissionsFor(name);
    if (granted.some((p) => dropped.includes(p))) {
      await this.writePermissions({ ...this.readPermissions(), [name]: granted.filter((p) => !dropped.includes(p)) });
    }
  }

  private async snapshotRights(name: string): Promise<PluginRights> {
    return {
      consent: this.readConsent()[name]?.requested ?? null,
      permissions: this.readPermissions()[name] ?? null,
      options: this.readOptions()[name] ?? null,
      repo: this.sources.get(name),
      secrets: await this.readSecretFile(name),
    };
  }

  private async restoreRights(name: string, rights: PluginRights): Promise<void> {
    const { [name]: _consent, ...consents } = this.readConsent();
    await this.writeConsent(rights.consent ? { ...consents, [name]: { requested: rights.consent } } : consents);
    const { [name]: _permissions, ...permissions } = this.readPermissions();
    await this.writePermissions(rights.permissions ? { ...permissions, [name]: rights.permissions } : permissions);
    const { [name]: _options, ...options } = this.readOptions();
    await this.writeOptions(rights.options ? { ...options, [name]: rights.options } : options);
    await this.sources.set(name, rights.repo);
    if ((await this.readSecretFile(name)) !== rights.secrets) {
      this.secretCache.delete(name);
      if (rights.secrets === null) await removePath(this.secretPath(name));
      else await writeFileAtomic(this.secretPath(name), rights.secrets);
    }
  }

  /** Liegt das Plugin in einem Ordner, der nicht seiner ID entspricht? Ein Update legte es doppelt an. */
  isMisplaced(name: string): boolean {
    return this.loaded.some((plugin) => {
      const folder = basename(plugin.dir);
      return plugin.name === name && (process.platform === 'win32' ? folder.toLowerCase() : folder) !== name;
    });
  }

  /**
   * Beendet ein einzelnes Plugin vor Austausch oder Entfernen: Registrierungen verschwinden, und
   * keine bisherige Instanz erreicht danach noch die Daten.
   */
  private unloadPlugin(name: string, state: 'unloaded' | 'revoked' = 'unloaded'): void {
    this.disposePlugin(name, state);
    this.dataEpochs.set(name, this.dataEpoch(name) + 1);
    const dropByPrefix = (map: Map<string, unknown>, prefix: string): void => {
      for (const key of [...map.keys()]) {
        if (key.startsWith(prefix)) map.delete(key);
      }
    };
    this.loaded = this.loaded.filter((plugin) => plugin.name !== name);
    this.configMiddlewares = this.configMiddlewares.filter((entry) => entry.name !== name);
    this.eventListeners = this.eventListeners.filter((entry) => entry.name !== name);
    dropByPrefix(this.tabProviders, `${name}:`);
    dropByPrefix(this.ipcHandlers, `${IPC_PREFIX}${name}:`);
    dropByPrefix(this.ipcListeners, `${IPC_PREFIX}${name}:`);
    dropByPrefix(this.pendingPermissionPrompts, `${name}:`);
    this.tabFocusListeners.delete(name);
    this.permissionListeners.delete(name);
  }

  private dataEpoch(name: string): number {
    return this.dataEpochs.get(name) ?? 0;
  }

  /** Haelt die Reihenfolge der Plugins stabil: sie bestimmt auch die Reihenfolge der Hooks. */
  private restorePosition(name: string, position: number): void {
    const plugin = this.loaded.find((entry) => entry.name === name);
    if (!plugin || position < 0) return;
    this.loaded = this.loaded.filter((entry) => entry !== plugin);
    this.loaded.splice(position, 0, plugin);
    const rank = new Map(this.loaded.map((entry, index) => [entry.name, index]));
    const byRank = (a: { name: string }, b: { name: string }): number =>
      (rank.get(a.name) ?? 0) - (rank.get(b.name) ?? 0);
    this.configMiddlewares = [...this.configMiddlewares].sort(byRank);
    this.eventListeners = [...this.eventListeners].sort(byRank);
  }

  uninstall(name: string): Promise<void> {
    return this.exclusive(async () => {
      const target = resolvePluginDir(this.pluginsDir, name);
      this.unloadPlugin(name, 'revoked');
      await this.storageQueue.run(name, async () => {
        this.dropPluginCaches(name);
        // Zuerst die Sicherungen: sonst kaeme das Plugin beim naechsten Start daraus zurueck.
        await discardBackups(this.pluginsDir, name);
        await removePath(target);
        await removePath(this.secretPath(name)).catch(() => {});
      });
      await this.revokeAllPermissions(name);
      await this.revokeApproval(name);
      await this.revokeOptions(name);
      await this.sources.set(name, null);
    });
  }

  setEnabled(name: string, enabled: boolean): Promise<void> {
    return this.exclusive(async () => {
      await writeManifestEnabled(resolvePluginDir(this.pluginsDir, name), enabled);
      await this.loadAllPlugins();
    });
  }

  async clearPluginData(name: string, caller?: LoadedPlugin): Promise<void> {
    const dir = resolvePluginDir(this.pluginsDir, name);
    await this.withStorage(name, caller, async () => {
      this.dropPluginCaches(name);
      await removePath(join(dir, 'data')).catch(() => {});
      await removePath(this.secretPath(name)).catch(() => {});
    });
  }

  // ------------------------------------------------------------ Hooks & Events

  async resolveConnectionConfig(
    host: Host,
    buildBase: () => Promise<HostConnectionConfig>,
  ): Promise<HostConnectionConfig> {
    // Eigene Kopie: ein Update waehrend des Aufbaus darf keine Middleware ueberspringen.
    const chain = [...this.configMiddlewares];
    let index = 0;
    const next = async (): Promise<HostConnectionConfig> => {
      const mw = chain[index++];
      if (!mw) return buildBase();
      return this.withTimeout(() => mw.handler(host, next), `${mw.name}:resolveConnectionConfig`);
    };
    return next();
  }

  emit(channel: string, payload: unknown): void {
    for (const { fn } of this.eventListeners) {
      try {
        fn(channel, payload);
      } catch (err) {
        log.error('[plugins] Event-Listener fehlgeschlagen:', err);
      }
    }
  }

  // ------------------------------------------------------------ Tabs / UI

  async getTab(plugin: string, tabId: string): Promise<PluginTabData> {
    const entry = this.tabProviders.get(`${plugin}:${tabId}`);
    if (!entry) throw new Error(withErrorCode(`Tab "${plugin}:${tabId}" nicht gefunden.`, 'plugin.tabMissing'));
    const data = await entry.provider(tabId, { url: entry.url });
    if (data?.url) {
      // Relative Plugin-URL IMMER gegen plugin:// aufloesen. Ein relativer Wert wuerde
      // sonst gegen die app://-Origin aufgeloest und mit "Bad request" scheitern.
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(data.url)) {
        data.url = `plugin://${plugin}/${data.url.replace(/^\/+/, '')}`;
      }
      return data;
    }
    // Text-Plugin ohne Provider-URL: falls ein UI-Einstieg existiert, diesen verwenden.
    return entry.url ? { ...data, url: entry.url } : data;
  }

  setTabFocus(plugin: string, tabId: string, type: 'opened' | 'closed' | 'focused' | 'blurred'): void {
    const listener = this.tabFocusListeners.get(plugin);
    try {
      listener?.({ type, tabId });
    } catch (err) {
      log.error('[plugins] Tab-Focus-Listener fehlgeschlagen:', err);
    }
  }

  // ------------------------------------------------------------ IPC-Bridge

  async invokeIpc(req: { plugin: string; channel: string; payload: unknown }): Promise<PluginIpcInvokeResponse> {
    const handler = this.ipcHandlers.get(`${IPC_PREFIX}${req.plugin}:${req.channel}`);
    if (!handler) {
      const listener = this.ipcListeners.get(`${IPC_PREFIX}${req.plugin}:${req.channel}`);
      if (listener) {
        try {
          listener(req.payload, {});
        } catch (err) {
          return { ok: false, error: (err as Error).message };
        }
        return { ok: true };
      }
      return { ok: false, error: `Kanal "${req.channel}" nicht registriert.` };
    }
    try {
      const value = await this.withTimeout(() => handler(req.payload, {}), `${req.plugin}:${req.channel}`);
      return { ok: true, value };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  // ------------------------------------------------------------ Dialoge

  private async showDialog(
    plugin: string,
    kind: DialogKind,
    opts: Record<string, unknown>,
  ): Promise<string | boolean | null> {
    const request: Omit<PluginDialogRequest, 'plugin'> = { kind, ...opts } as Omit<PluginDialogRequest, 'plugin'>;
    return this.services.dialog(request, plugin);
  }

  // ------------------------------------------------------------ Secrets / Persistenz / Berechtigungen

  async secretSet(name: string, key: string, value: string, caller?: LoadedPlugin): Promise<void> {
    // ID zuerst validieren: eine ungueltige ID wird abgelehnt, bevor irgendein
    // Keystore-Zugriff (oder eine Dateisystem-Operation) stattfindet.
    assertPluginId(name);
    const safe = this.getSafeStorage();
    if (!safe?.isEncryptionAvailable()) throw new Error('System-Keystore nicht verfuegbar.');
    if (isInsecureStorageBackend(safe)) {
      // Electron faellt auf Linux ohne Keyring auf das Backend "basic_text" zurueck: der
      // "Schluessel" steckt dann im Klartext im Chromium-Code, die Datei ist praktisch
      // ungeschuetzt. Lieber laut scheitern als still unsicher speichern.
      throw new Error('System-Keystore bietet keine Verschluesselung (Backend "basic_text").');
    }
    await this.withStorage(name, caller, async () => {
      const data = await this.readSecrets(name);
      data[key] = safe.encryptString(value).toString('base64');
      await this.writeSecrets(name, data);
    });
  }
  async secretGet(name: string, key: string, caller?: LoadedPlugin): Promise<string | undefined> {
    assertPluginId(name);
    const safe = this.getSafeStorage();
    if (!safe?.isEncryptionAvailable()) return undefined;
    if (isInsecureStorageBackend(safe)) {
      log.warn('[plugins] Keystore-Backend "basic_text" aktiv - Secrets sind nicht geschuetzt.');
      return undefined;
    }
    const enc = await this.withStorage(name, caller, async () => (await this.readSecrets(name))[key]);
    if (!enc) return undefined;
    try {
      return safe.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      return undefined;
    }
  }
  secretDelete(name: string, key: string, caller?: LoadedPlugin): Promise<void> {
    return this.withStorage(name, caller, async () => {
      const data = await this.readSecrets(name);
      delete data[key];
      await this.writeSecrets(name, data);
    });
  }
  secretList(name: string, caller?: LoadedPlugin): Promise<string[]> {
    return this.withStorage(name, caller, async () => Object.keys(await this.readSecrets(name)));
  }

  storageSet(name: string, key: string, value: string, caller?: LoadedPlugin): Promise<void> {
    return this.withStorage(name, caller, async () => {
      const data = await this.readStorage(name);
      data[key] = value;
      await this.writeStorage(name, data);
    });
  }
  storageGet(name: string, key: string, caller?: LoadedPlugin): Promise<string | undefined> {
    return this.withStorage(name, caller, async () => (await this.readStorage(name))[key]);
  }
  storageDelete(name: string, key: string, caller?: LoadedPlugin): Promise<void> {
    return this.withStorage(name, caller, async () => {
      const data = await this.readStorage(name);
      delete data[key];
      await this.writeStorage(name, data);
    });
  }
  /**
   * Serialisiert Zugriffe auf Storage und Secrets. Was vor einem Austausch angefragt wurde, laeuft
   * vor ihm durch; nur Zugriffe einer zurueckgerollten Version verfallen auch in der Warteschlange.
   */
  private async withStorage<T>(name: string, caller: LoadedPlugin | undefined, task: () => Promise<T>): Promise<T> {
    if (caller) this.requireDataAccess(caller);
    return this.storageQueue.run(name, () => {
      if (caller?.state === 'revoked') throw inactiveError(caller);
      return task();
    });
  }

  /**
   * Beim blossen Neuladen darf eine beendete Instanz noch speichern, denn ein asynchrones `dispose()`
   * ist dann oft nicht fertig. Ab Austausch oder Entfernen gehoeren die Daten der naechsten Version;
   * das gilt auch, wenn jemand die Dateien von Hand getauscht hat.
   */
  private requireDataAccess(plugin: LoadedPlugin): void {
    const { name, version, state, dataEpoch } = plugin;
    const current = this.loaded.filter((entry) => entry.name === name);
    const isSameVersion = current.length === 0 || current.some((entry) => entry.version === version);
    if (dataEpoch !== this.dataEpoch(name) || (state !== 'active' && !isSameVersion)) {
      throw inactiveError(plugin);
    }
  }
  storageDir(name: string): string {
    return join(resolvePluginDir(this.pluginsDir, name), 'data');
  }

  /**
   * WIRKSAME Berechtigungen eines Plugins: ausschliesslich vom Benutzer erteilte Rechte.
   * Manifest-Deklarationen erscheinen hier bewusst NICHT - sie sind nur eine Anfrage.
   */
  permissionsFor(name: string): PluginPermission[] {
    if (!isValidPluginId(name)) {
      return [];
    }
    const all = this.readPermissions();
    return (all[name] ?? []).filter(isPluginPermission);
  }

  /** Optionen eines Plugins (Default: askPermission-Dialog ist aktiv). */
  optionsFor(name: string): PluginOptions {
    if (!isValidPluginId(name)) {
      return { ...PLUGIN_OPTIONS_DEFAULTS };
    }
    const stored = this.readOptions()[name];
    return stored ? { ...stored } : { ...PLUGIN_OPTIONS_DEFAULTS };
  }

  /** Schreibt bekannte Optionen eines Plugins; unbekannte/falsch typisierte Werte werden ignoriert. */
  async setOptions(name: string, patch: PluginOptionsPatch): Promise<PluginOptions> {
    const pluginId = assertPluginId(name);
    const current = this.optionsFor(pluginId);
    const next: PluginOptions = {
      autoApprovePermissions:
        typeof patch?.autoApprovePermissions === 'boolean'
          ? patch.autoApprovePermissions
          : current.autoApprovePermissions,
    };
    const all = this.readOptions();
    all[pluginId] = next;
    await this.writeOptions(all);
    return { ...next };
  }

  /**
   * Least Privilege: Ohne erteilte Berechtigung wird beim ersten Zugriff ein
   * Berechtigungs-Dialog angezeigt. Bei Zustimmung wird dauerhaft erteilt, sonst geworfen.
   * Parallele Anfragen fuer dieselbe Berechtigung teilen sich EINEN Dialog.
   * Ist fuer dieses Plugin `autoApprovePermissions` aktiv, wird der Dialog uebersprungen und
   * die Berechtigung direkt (dauerhaft) erteilt.
   */
  private async requirePermission(plugin: LoadedPlugin, permission: PluginPermission): Promise<void> {
    const { name } = plugin;
    requireActive(plugin);
    if (this.permissionsFor(name).includes(permission)) {
      return;
    }
    if (this.optionsFor(name).autoApprovePermissions) {
      await this.grantPermission(name, permission);
      log.info(`[plugins] Berechtigung "${permission}" fuer "${name}" automatisch erteilt (Auto-Freigabe aktiv).`);
      requireActive(plugin);
      return;
    }
    const key = `${name}:${permission}`;
    let pending = this.pendingPermissionPrompts.get(key);
    if (!pending) {
      const prompt = this.askPermission(plugin, permission).finally(() => {
        if (this.pendingPermissionPrompts.get(key) === prompt) this.pendingPermissionPrompts.delete(key);
      });
      pending = prompt;
      this.pendingPermissionPrompts.set(key, pending);
    }
    if (!(await pending)) {
      throw new Error(`Berechtigung "${permission}" wurde verweigert.`);
    }
    requireActive(plugin);
  }

  /** Zeigt den Zustimmungs-Dialog und speichert eine Zustimmung dauerhaft. */
  private async askPermission(plugin: LoadedPlugin, permission: PluginPermission): Promise<boolean> {
    const { name } = plugin;
    const granted = await this.services.dialog(
      {
        kind: 'confirm',
        permission,
        title: 'Plugin-Berechtigung angefragt',
        message: `Das Plugin "${name}" moechte auf "${permission}" zugreifen. Erlauben?`,
        okLabel: 'Erlauben',
        cancelLabel: 'Verweigern',
      },
      name,
    );
    // Waehrend der Dialog offen war, kann das Plugin entfernt, ersetzt oder gesperrt worden sein.
    requireActive(plugin);
    if (granted) {
      await this.grantPermission(name, permission);
      return true;
    }
    return false;
  }

  /** Erteilt eine bekannte Berechtigung. Unbekannte Werte werden abgewiesen. */
  async grantPermission(name: string, permission: PluginPermission): Promise<void> {
    const pluginId = assertPluginId(name);
    if (!isPluginPermission(permission)) {
      throw new Error(`Unbekannte Berechtigung "${String(permission)}".`);
    }
    const all = this.readPermissions();
    const list = (all[pluginId] ?? []).filter(isPluginPermission);
    if (!list.includes(permission)) list.push(permission);
    all[pluginId] = list;
    await this.writePermissions(all);
    this.permissionListeners.get(pluginId)?.([...list]);
  }
  async revokePermission(name: string, permission: PluginPermission): Promise<void> {
    const pluginId = assertPluginId(name);
    if (!isPluginPermission(permission)) {
      throw new Error(`Unbekannte Berechtigung "${String(permission)}".`);
    }
    const all = this.readPermissions();
    all[pluginId] = (all[pluginId] ?? []).filter((p) => p !== permission);
    await this.writePermissions(all);
    this.permissionListeners.get(pluginId)?.([...(all[pluginId] ?? [])]);
  }
  private async revokeAllPermissions(name: string): Promise<void> {
    const all = this.readPermissions();
    delete all[name];
    await this.writePermissions(all);
    this.permissionListeners.get(name)?.([]);
  }
  private async revokeOptions(name: string): Promise<void> {
    const all = this.readOptions();
    if (all[name]) {
      delete all[name];
      await this.writeOptions(all);
    }
  }

  // ------------------------------------------------------------ Freigabe (Zustimmung)

  /**
   * Freigabe des Plugin-Codes. Vor der Freigabe wird **kein** Plugin-Code ausgefuehrt
   * (`loadAll` ueberspringt nicht freigegebene Plugins) - unabhaengig von den Berechtigungen,
   * denn Plugin-Logik laeuft mit Node-Rechten im Main-Process.
   */
  approve(name: string): Promise<void> {
    return this.exclusive(() => this.grantApproval(name));
  }

  private async grantApproval(name: string): Promise<void> {
    const plugin = this.loaded.find((p) => p.name === name);
    if (!plugin) {
      throw new Error(withErrorCode(`Plugin "${name}" ist nicht installiert.`, 'plugin.notInstalled', { name }));
    }
    const all = this.readConsent();
    all[plugin.name] = { requested: [...plugin.requestedPermissions] };
    await this.writeConsent(all);
    plugin.approved = true;
  }

  /** Verweigert die Freigabe dauerhaft: Code bleibt ungeladen, alle Rechte werden entzogen. */
  deny(name: string): Promise<void> {
    return this.exclusive(async () => {
      await this.revokeApproval(name);
      await this.revokeAllPermissions(name);
      const plugin = this.loaded.find((p) => p.name === name);
      if (plugin) plugin.approved = false;
    });
  }

  private async revokeApproval(name: string): Promise<void> {
    const all = this.readConsent();
    if (all[name]) {
      delete all[name];
      await this.writeConsent(all);
    }
  }

  /** true, wenn eine Zustimmung fuer GENAU die aktuell angeforderten Berechtigungen vorliegt. */
  private hasConsent(name: string, requested: PluginPermission[]): boolean {
    const consent = this.readConsent()[name];
    if (!consent) return false;
    const a = [...new Set(consent.requested)].sort();
    const b = [...new Set(requested)].sort();
    return a.length === b.length && a.every((p, i) => p === b[i]);
  }

  /**
   * App-Versionen ohne Freigabe kannten nur `permissions.json`. Fehlt `consent.json` ganz, gelten
   * Plugins mit erteilten Rechten einmalig als freigegeben, sonst waeren sie nach dem App-Update
   * inaktiv. Danach existiert die Datei immer, auch leer: Rechte allein sind nie eine Freigabe.
   */
  private async migrateLegacyConsent(folders: string[]): Promise<void> {
    if (this.consentCache || (await entryExists(this.consentPath()))) return;
    const permissions = this.readPermissions();
    const consents: Record<string, PluginConsent> = {};
    for (const folder of folders) {
      const manifest = await readValidatedManifest(join(this.pluginsDir, folder)).catch(() => null);
      if (manifest && !folder.startsWith('.') && manifest.name in permissions) {
        consents[manifest.name] = { requested: [...manifest.requestedPermissions] };
      }
    }
    // Nicht schreibbar (Platte voll, nur lesbar): der Wert gilt trotzdem fuer diese Sitzung.
    await this.writeConsent(consents).catch((err) =>
      log.error('[plugins] consent.json konnte nicht angelegt werden:', err),
    );
  }

  // ------------------------------------------------------------ intern

  private reset(): void {
    for (const p of this.loaded) this.disposePlugin(p.name);
    for (const sessionId of this.shellSessions.keys()) {
      void this.services.closeTerminal(sessionId).catch(() => {});
    }
    this.shellSessions.clear();
    this.loaded = [];
    this.configMiddlewares = [];
    this.eventListeners = [];
    this.tabProviders.clear();
    this.tabFocusListeners.clear();
    this.ipcHandlers.clear();
    this.ipcListeners.clear();
    this.permissionListeners.clear();
    this.pendingPermissionPrompts.clear();
  }

  /**
   * Fuehrt eine Plugin-Funktion mit Timeout aus. Ein hängendes/synchron blockierendes
   * Plugin kann die App so nicht mehr dauerhaft einfrieren (Punkt 4 der Performance-Analyse).
   * Ablauf statt des Promises; fuer synchrone Endlos-Loops hilft nur echtes Prozess-Isolation.
   */
  private async withTimeout<T>(fn: () => Promise<T> | T, name: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(fn),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Plugin-Hook "${name}" hat das Zeitlimit (${HOOK_TIMEOUT_MS} ms) ueberschritten.`)),
            HOOK_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Liefert die Shell-Session nur zurueck, wenn sie diesem Plugin gehoert (kein Cross-Plugin-Zugriff). */
  private requireShellSession(name: string, sessionId: string): ShellSessionEntry {
    const entry = this.shellSessions.get(sessionId);
    if (!entry || entry.plugin !== name) {
      throw new Error('Shell-Session nicht gefunden oder gehoert nicht zu diesem Plugin.');
    }
    return entry;
  }

  private disposePlugin(name: string, state: 'unloaded' | 'revoked' = 'unloaded'): void {
    // Offene Shell-Sessions des Plugins schliessen (keine verwaisten PTY-Sessions).
    for (const [sessionId, entry] of this.shellSessions) {
      if (entry.plugin === name) {
        this.shellSessions.delete(sessionId);
        void this.services.closeTerminal(sessionId).catch(() => {});
      }
    }
    const p = this.loaded.find((l) => l.name === name);
    try {
      p?.dispose?.();
    } catch (err) {
      log.error(`[plugins] dispose von "${name}" fehlgeschlagen:`, err);
    }
    if (p) p.state = state;
  }

  /**
   * Laedt ein Plugin aus seinem Ordner. Wirft nie: ein kaputtes Plugin darf den App-Start nicht
   * verhindern. `failure` ist gesetzt, wenn Code laufen sollte, aber nicht geladen werden konnte.
   */
  private async loadDir(dir: string): Promise<{ failure?: unknown }> {
    let manifest: ValidatedManifest | null;
    try {
      manifest = await readValidatedManifest(dir);
    } catch (err) {
      log.warn(`[plugins] Manifest in "${dir}" ist ungueltig - wird ignoriert:`, err);
      return { failure: err };
    }
    if (!manifest) return { failure: new Error('Manifest fehlt.') };

    const plugin: LoadedPlugin = {
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      dir,
      enabled: manifest.enabled,
      tabs: manifest.tabs,
      hasUi: Boolean(manifest.uiEntry),
      uiEntry: manifest.uiEntry,
      manifestRepo: manifest.repo,
      requestedPermissions: manifest.requestedPermissions,
      approved: false,
      state: 'active',
      dataEpoch: this.dataEpoch(manifest.name),
      session: new Map(),
    };
    plugin.approved = this.hasConsent(plugin.name, plugin.requestedPermissions);
    // Deaktivierte Plugins werden trotzdem gelistet (damit man sie wieder aktivieren kann),
    // aber NICHT registriert (keine Hooks/Tabs/Events/IPC) - nur `loaded` wird gefuellt.
    this.loaded.push(plugin);
    if (!plugin.enabled) return {};

    // Ohne Zustimmung wird KEIN Plugin-Code ausgefuehrt: Plugin-Logik laeuft mit Node-Rechten
    // im Main-Process, die SDK-Berechtigungen sind keine Sandbox davor.
    if (!plugin.approved) {
      log.warn(`[plugins] "${plugin.name}" ist nicht freigegeben - Code wird nicht geladen.`);
      return {};
    }

    try {
      // Interop: CommonJS (`module.exports = { register }`) UND ESM/esbuild-Interop
      // (`module.exports = { default: { register } }`) unterstuetzen.
      const mainPath = resolvePluginEntry(dir, manifest.main, 'main');
      if (!(await entryExists(mainPath))) throw new Error('Einstiegsdatei (main) fehlt.');
      const raw = requireShim(mainPath) as PluginModule & { default?: PluginModule };
      const mod = typeof raw?.register === 'function' ? raw : (raw?.default ?? raw);
      if (typeof mod?.register !== 'function') throw new Error('Modul exportiert kein register().');
      const api = this.buildApi(plugin);
      // Vor register(): auch eine halb gestartete Version muss sich beenden lassen.
      if (typeof mod.dispose === 'function') {
        plugin.dispose = () => mod.dispose?.(api);
      }
      mod.register(api);
      return {};
    } catch (err) {
      log.error(`[plugins] Laden von "${manifest.name}" fehlgeschlagen:`, err);
      return { failure: err };
    }
  }

  private buildApi(plugin: LoadedPlugin): PluginApi {
    const name = plugin.name;
    const uiUrl = plugin.hasUi ? `plugin://${name}/${plugin.uiEntry ?? 'index.html'}` : undefined;

    // Kanal fuer persistente Shell-Sessions (Daten/Close-Subscription + Schreiben).
    const shellChannel: ShellSessionChannel = {
      write: (sessionId, data) => this.services.writeTerminal(sessionId, data),
      onData: (sessionId, listener) => this.services.onTerminalData(sessionId, listener),
      onClose: (sessionId, listener) => this.services.onTerminalClose(sessionId, listener),
    };

    // Eine beendete Version darf sich nicht mehr registrieren: das wuerde die neue ueberschreiben.
    const whileActive = (registerEntry: () => void): void => {
      if (plugin.state === 'active') registerEntry();
    };
    const addListener = (entry: { name: string; fn: PluginEventListener }): void =>
      whileActive(() => void this.eventListeners.push(entry));

    // Beide Signaturen: globaler Listener (channel, payload) UND channel-spezifischer Listener.
    const onEvent = (first: PluginEventListener | string, second?: (payload: unknown) => void): void => {
      if (typeof first === 'string') {
        if (typeof second !== 'function') {
          throw new Error(`events.on("${first}") benoetigt eine Listener-Funktion.`);
        }
        addListener({
          name,
          fn: (channel, payload) => {
            if (channel === first) {
              second(payload);
            }
          },
        });
        return;
      }
      if (typeof first !== 'function') {
        throw new Error('events.on benoetigt eine Listener-Funktion oder (channel, listener).');
      }
      addListener({ name, fn: first });
    };

    const api: PluginApi = {
      meta: { id: () => name },
      log: {
        info: (m) => this.captureLog(name, 'info', m),
        warn: (m) => this.captureLog(name, 'warn', m),
        error: (m) => this.captureLog(name, 'error', m),
      },
      hooks: {
        resolveConnectionConfig: (handler) => whileActive(() => void this.configMiddlewares.push({ name, handler })),
      },
      events: {
        on: onEvent as PluginApi['events']['on'],
      },
      tabs: {
        register: (tab, provider) =>
          whileActive(() => {
            this.tabProviders.set(`${name}:${tab.id}`, { provider, url: uiUrl });
            if (!plugin.tabs.some((t) => t.id === tab.id)) plugin.tabs.push(tab);
          }),
        onFocus: (listener) => whileActive(() => void this.tabFocusListeners.set(name, listener)),
      },
      ipc: {
        handle: (channel, handler) =>
          whileActive(() => void this.ipcHandlers.set(`${IPC_PREFIX}${name}:${channel}`, handler as never)),
        on: (channel, handler) =>
          whileActive(() => void this.ipcListeners.set(`${IPC_PREFIX}${name}:${channel}`, handler)),
        send: (channel, payload) => this.services.emitToUi({ plugin: name, channel, payload }),
        stream: (channel, payload) => this.services.emitToUi({ plugin: name, channel, payload }),
      },
      dialog: {
        prompt: (o) => this.showDialog(name, 'prompt', o) as Promise<string | null>,
        multiline: (o) => this.showDialog(name, 'multiline', o) as Promise<string | null>,
        secret: (o) => this.showDialog(name, 'secret', o) as Promise<string | null>,
        confirm: (o) => this.showDialog(name, 'confirm', o) as Promise<boolean>,
        select: (o) => this.showDialog(name, 'select', o) as Promise<string | null>,
      },
      secrets: {
        set: (k, v) => this.secretSet(name, k, v, plugin),
        get: (k) => this.secretGet(name, k, plugin),
        delete: (k) => this.secretDelete(name, k, plugin),
        list: () => this.secretList(name, plugin),
      },
      storage: {
        get: (k) => this.storageGet(name, k, plugin),
        set: (k, v) => this.storageSet(name, k, v, plugin),
        delete: (k) => this.storageDelete(name, k, plugin),
        dir: async () => {
          this.requireDataAccess(plugin);
          return this.storageDir(name);
        },
        clear: () => this.clearPluginData(name, plugin),
      },
      session: {
        get: (k) => plugin.session.get(k),
        set: (k, v) => void plugin.session.set(k, v),
        delete: (k) => void plugin.session.delete(k),
      },
      permissions: {
        list: async () => {
          requireActive(plugin);
          return this.permissionsFor(name);
        },
        onChanged: (listener) => whileActive(() => void this.permissionListeners.set(name, listener)),
      },
      services: {
        hosts: {
          list: async () => {
            await this.requirePermission(plugin, 'hosts');
            return this.services.hosts();
          },
          get: async (hostId) => {
            await this.requirePermission(plugin, 'hosts');
            return this.services.hosts().find((host) => host.id === hostId);
          },
        },
      },
      settings: {
        getAll: async () => {
          await this.requirePermission(plugin, 'settings');
          return {
            user: this.services.getUserSettings(),
            vault: this.services.getVaultSettings(),
          };
        },
      },
      ssh: {
        exec: async (hostId, command, opts) => {
          await this.requirePermission(plugin, 'exec');
          const target = requireNonEmptyString(hostId, 'hostId');
          const cmd = requireNonEmptyString(command, 'command');
          const timeoutMs = resolveExecTimeout(opts?.timeoutMs);
          const stdin = resolveStdin(opts?.stdin);
          return this.services.exec(target, cmd, timeoutMs, stdin);
        },
        listSessions: async () => {
          await this.requirePermission(plugin, 'terminal');
          return this.services.listSessions();
        },
        openSession: async (hostId) => {
          await this.requirePermission(plugin, 'terminal');
          const target = requireNonEmptyString(hostId, 'hostId');
          const { sessionId } = await this.services.openTerminal(target);
          this.shellSessions.set(sessionId, { plugin: name, hostId: target, queue: Promise.resolve() });
          this.services.onTerminalClose(sessionId, () => this.shellSessions.delete(sessionId));
          // Zwischen den Kommandos wuerde Getipptes mit dem naechsten Kommando verschmelzen.
          this.services.setTerminalInput(sessionId, false);
          // Shell fuer Tool-Ausgaben einrichten (Echo/Prompt aus); Ergebnis wird verworfen.
          await primeShellSession(shellChannel, sessionId);
          this.services.clearTerminalReplay(sessionId);
          return { sessionId };
        },
        run: async (sessionId, command, opts) => {
          await this.requirePermission(plugin, 'terminal');
          const sid = requireNonEmptyString(sessionId, 'sessionId');
          const entry = this.requireShellSession(name, sid);
          const cmd = requireNonEmptyString(command, 'command');
          const timeoutMs = resolveExecTimeout(opts?.timeoutMs);
          const label = opts?.label === undefined ? undefined : requireString(opts.label, 'label');
          // Aufrufe auf derselben Session serialisieren (sonst wuerden sich Marker vermischen).
          const run = entry.queue.then(async () => {
            // Waehrend des Wartens beendet: ohne diese Pruefung liefe das Kommando in den Timeout.
            this.requireShellSession(name, sid);
            if (this.services.takeTerminalInputFlag(sid)) await discardTypedInput(shellChannel, sid);
            if (label !== undefined) this.services.showInTerminal(sid, formatCommandLine(label));
            this.services.setTerminalInput(sid, true);
            try {
              return await runShellCommand(shellChannel, sid, cmd, timeoutMs);
            } finally {
              this.services.setTerminalInput(sid, false);
            }
          });
          entry.queue = run.then(
            () => undefined,
            () => undefined,
          );
          return run;
        },
        closeSession: async (sessionId) => {
          await this.requirePermission(plugin, 'terminal');
          const sid = requireNonEmptyString(sessionId, 'sessionId');
          const entry = this.shellSessions.get(sid);
          if (!entry || entry.plugin !== name) {
            return;
          }
          this.shellSessions.delete(sid);
          await this.services.closeTerminal(sid);
        },
      },
      terminal: {
        open: async (hostId, o) => {
          await this.requirePermission(plugin, 'terminal');
          const target = requireNonEmptyString(hostId, 'hostId');
          return this.services.openTerminal(target, o?.command);
        },
        write: async (sessionId, data) => {
          await this.requirePermission(plugin, 'terminal');
          return this.services.writeTerminal(sessionId, data);
        },
        resize: async (sessionId, cols, rows) => {
          await this.requirePermission(plugin, 'terminal');
          return this.services.resizeTerminal(sessionId, cols, rows);
        },
        close: async (sessionId) => {
          await this.requirePermission(plugin, 'terminal');
          return this.services.closeTerminal(sessionId);
        },
      },
      sftp: {
        upload: async (hostId, local, remote) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpTransfer('upload', hostId, local, remote);
        },
        download: async (hostId, local, remote) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpTransfer('download', hostId, local, remote);
        },
        cancel: async (id) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpCancel(id);
        },
        list: async (hostId, path) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpList(requireNonEmptyString(hostId, 'hostId'), requireNonEmptyString(path, 'path'));
        },
        stat: async (hostId, path) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpStat(requireNonEmptyString(hostId, 'hostId'), requireNonEmptyString(path, 'path'));
        },
        mkdir: async (hostId, path) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpMkdir(requireNonEmptyString(hostId, 'hostId'), requireNonEmptyString(path, 'path'));
        },
        rename: async (hostId, oldPath, newPath) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpRename(
            requireNonEmptyString(hostId, 'hostId'),
            requireNonEmptyString(oldPath, 'oldPath'),
            requireNonEmptyString(newPath, 'newPath'),
          );
        },
        remove: async (hostId, path, opts) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpRemove(
            requireNonEmptyString(hostId, 'hostId'),
            requireNonEmptyString(path, 'path'),
            resolveRecursive(opts?.recursive),
          );
        },
        readFile: async (hostId, path, opts) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpReadFile(
            requireNonEmptyString(hostId, 'hostId'),
            requireNonEmptyString(path, 'path'),
            resolveEncoding(opts?.encoding),
          );
        },
        writeFile: async (hostId, path, data, opts) => {
          await this.requirePermission(plugin, 'sftp');
          return this.services.sftpWriteFile(
            requireNonEmptyString(hostId, 'hostId'),
            requireNonEmptyString(path, 'path'),
            requireString(data, 'data'),
            resolveEncoding(opts?.encoding),
          );
        },
      },
      windows: {
        openPanel: async (url, o) => {
          await this.requirePermission(plugin, 'windows');
          // Relative URL -> gegen die plugin://-Origin des Plugins aufloesen, sonst
          // laedt das Fenster gegen app:// und zeigt "Bad request".
          const resolved = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : `plugin://${name}/${url.replace(/^\/+/, '')}`;
          return this.services.openWindow(resolved, o);
        },
        closePanel: async (id) => {
          await this.requirePermission(plugin, 'windows');
          return this.services.closeWindow(id);
        },
        openTerminal: async (hostId, o) => {
          await this.requirePermission(plugin, 'terminal');
          await this.requirePermission(plugin, 'windows');
          return this.services.openTerminalWindow(hostId, o?.command);
        },
        attachSession: async (sessionId, o) => {
          await this.requirePermission(plugin, 'terminal');
          await this.requirePermission(plugin, 'windows');
          const sid = requireNonEmptyString(sessionId, 'sessionId');
          const entry = this.requireShellSession(name, sid);
          if (!entry.isIntroduced) {
            entry.isIntroduced = true;
            const isGerman = this.services.getUserSettings().language === 'de';
            this.services.showInTerminal(sid, formatSessionNotice(name, isGerman));
          }
          return this.services.attachTerminalWindow(entry.hostId, sid, o?.focus !== false);
        },
        openSftp: async (hostId) => {
          await this.requirePermission(plugin, 'sftp');
          await this.requirePermission(plugin, 'windows');
          return this.services.openSftpWindow(hostId);
        },
        closeWindow: async (id) => {
          await this.requirePermission(plugin, 'windows');
          return this.services.closeWindow(id);
        },
      },
    };
    return api;
  }

  // ------------------------------------------------------------ Datei-Helfer

  /** Entfernt die In-Memory-Caches eines Plugins (Storage/Secrets), z.B. bei clear/uninstall. */
  private dropPluginCaches(name: string): void {
    this.storageCache.delete(name);
    this.secretCache.delete(name);
  }

  /** Erfasst einen Plugin-Log-Eintrag (Ring-Puffer) + schreibt ins App-Log. */
  private captureLog(name: string, level: PluginLogLevel, message: string): void {
    this.logs.push({ plugin: name, level, message, ts: Date.now() });
    if (this.logs.length > this.LOG_LIMIT) {
      this.logs.splice(0, this.logs.length - this.LOG_LIMIT);
    }
    const fn = level === 'warn' ? log.warn : level === 'error' ? log.error : log.info;
    fn(`[plugin:${name}] ${message}`);
  }

  /**
   * Test-Hook fuer den SafeStorage. Semantik bewusst dreiwertig:
   * - `null`      (Default) = Produktion, `electron.safeStorage` wird lazy geladen
   * - `undefined` = Keystore ausdruecklich NICHT verfuegbar
   * - Objekt      = injizierter Mock (Tests)
   */
  setSafeStorageOverride(override: Electron.SafeStorage | undefined | null): void {
    this.safeStorageOverride = override;
  }

  /** Lazy-Zugriff auf Electron safeStorage (im Test/ohne Electron undefined). */
  private getSafeStorage(): Electron.SafeStorage | undefined {
    if (this.safeStorageOverride !== null) {
      return this.safeStorageOverride ?? undefined;
    }
    return electronSafeStorage();
  }

  private async writeJson(path: string, data: unknown): Promise<void> {
    const content = JSON.stringify(data);
    await this.fileQueue.run(path, async () => {
      await fs.mkdir(dirname(path), { recursive: true });
      await writeFileAtomic(path, content);
    });
  }

  private readSecretFile(name: string): Promise<string | null> {
    return fs.readFile(this.secretPath(name), 'utf8').catch(() => null);
  }
  private secretPath(name: string): string {
    // ID-Validierung inklusive: der Dateiname entsteht nie aus Rohtext des Renderers/Manifests.
    return join(this.pluginsDir, '.secrets', `${assertPluginId(name)}.json`);
  }
  private async readSecrets(name: string): Promise<Record<string, string>> {
    const cached = this.secretCache.get(name);
    if (cached) return cached;
    let data: Record<string, string>;
    try {
      data = JSON.parse(await fs.readFile(this.secretPath(name), 'utf8'));
    } catch {
      data = {};
    }
    this.secretCache.set(name, data);
    return data;
  }
  private async writeSecrets(name: string, data: Record<string, string>): Promise<void> {
    const p = this.secretPath(name);
    this.secretCache.set(name, data);
    await this.writeJson(p, data);
  }

  private storagePath(name: string): string {
    return join(this.storageDir(name), 'storage.json');
  }
  private async readStorage(name: string): Promise<Record<string, string>> {
    const cached = this.storageCache.get(name);
    if (cached) return cached;
    let data: Record<string, string>;
    try {
      data = JSON.parse(await fs.readFile(this.storagePath(name), 'utf8'));
    } catch {
      data = {};
    }
    this.storageCache.set(name, data);
    return data;
  }
  private async writeStorage(name: string, data: Record<string, string>): Promise<void> {
    const p = this.storagePath(name);
    this.storageCache.set(name, data);
    await this.writeJson(p, data);
  }

  private permissionsPath(): string {
    return join(this.pluginsDir, 'permissions.json');
  }
  private readPermissions(): Record<string, PluginPermission[]> {
    if (this.permissionsCache) return this.permissionsCache;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.permissionsPath(), 'utf8'));
    } catch {
      raw = {};
    }
    // Externe/korrupte Daten: nur bekannte Berechtigungen und nur Arrays uebernehmen.
    const clean: Record<string, PluginPermission[]> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!isValidPluginId(key) || !Array.isArray(value)) continue;
        clean[key] = value.filter(isPluginPermission);
      }
    }
    this.permissionsCache = clean;
    return clean;
  }
  private async writePermissions(data: Record<string, PluginPermission[]>): Promise<void> {
    this.permissionsCache = data;
    await this.writeJson(this.permissionsPath(), data);
  }

  private optionsPath(): string {
    return join(this.pluginsDir, 'options.json');
  }
  private readOptions(): Record<string, PluginOptions> {
    if (this.optionsCache) return this.optionsCache;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.optionsPath(), 'utf8'));
    } catch {
      raw = {};
    }
    // Externe/korrupte Daten: nur bekannte Plugin-IDs und Boolean-Optionen uebernehmen.
    const clean: Record<string, PluginOptions> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!isValidPluginId(key) || !value || typeof value !== 'object') continue;
        const autoApprove = (value as { autoApprovePermissions?: unknown }).autoApprovePermissions;
        clean[key] = {
          autoApprovePermissions:
            typeof autoApprove === 'boolean' ? autoApprove : PLUGIN_OPTIONS_DEFAULTS.autoApprovePermissions,
        };
      }
    }
    this.optionsCache = clean;
    return clean;
  }
  private async writeOptions(data: Record<string, PluginOptions>): Promise<void> {
    this.optionsCache = data;
    await this.writeJson(this.optionsPath(), data);
  }

  private consentPath(): string {
    return join(this.pluginsDir, 'consent.json');
  }
  /**
   * Liest die gespeicherten Freigaben (nur lesend). Bestehende Berechtigungsdaten uebernimmt
   * `migrateLegacyConsent` beim ersten Laden.
   */
  private readConsent(): Record<string, PluginConsent> {
    if (this.consentCache) return this.consentCache;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.consentPath(), 'utf8'));
    } catch {
      raw = {};
    }
    const consent: Record<string, PluginConsent> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!isValidPluginId(key) || !value || typeof value !== 'object') continue;
        const requested = (value as { requested?: unknown }).requested;
        consent[key] = {
          requested: Array.isArray(requested) ? requested.filter(isPluginPermission) : [],
        };
      }
    }
    this.consentCache = consent;
    return consent;
  }
  private async writeConsent(data: Record<string, PluginConsent>): Promise<void> {
    this.consentCache = data;
    await this.writeJson(this.consentPath(), data);
  }
}

/** Wirft, wenn diese Instanz beendet, ersetzt, zurueckgerollt oder ihre Freigabe entzogen wurde. */
function requireActive(plugin: LoadedPlugin): void {
  if (plugin.state !== 'active' || !plugin.approved) {
    throw inactiveError(plugin);
  }
}

function inactiveError({ name }: LoadedPlugin): Error {
  return new Error(`Plugin "${name}" ist nicht mehr aktiv.`);
}

/** Validiert externe Plugin-Argumente zur Laufzeit (TypeScript-Typen sind nur Compile-Zeit). */
function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} muss ein String sein.`);
  }
  return value;
}

function requireNonEmptyString(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (text.trim() === '') {
    throw new Error(`${label} darf nicht leer sein.`);
  }
  return text;
}

function resolveEncoding(value: unknown): SftpFileEncoding {
  if (value === undefined) {
    return 'utf8';
  }
  if (value !== 'utf8' && value !== 'base64') {
    throw new Error('encoding muss "utf8" oder "base64" sein.');
  }
  return value;
}

function resolveExecTimeout(value: unknown): number {
  if (value === undefined) {
    return DEFAULT_EXEC_TIMEOUT_MS;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error('timeoutMs muss eine positive Zahl sein.');
  }
  return Math.min(Math.floor(value), MAX_EXEC_TIMEOUT_MS);
}

function resolveStdin(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return requireString(value, 'stdin');
}

function resolveRecursive(value: unknown): boolean {
  if (value === undefined) {
    return false;
  }
  if (typeof value !== 'boolean') {
    throw new Error('recursive muss ein Boolean sein.');
  }
  return value;
}
