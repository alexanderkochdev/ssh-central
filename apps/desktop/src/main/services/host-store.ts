import { constants, promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Host, HostDeleteRequest } from '@ssh-central/ipc-contracts';
import { VaultError, type KdbxVault, renameWithRetry } from '@ssh-central/vault';
import { SerialQueue } from '../plugin/serial-queue.js';
import { parseHost, toHostRecord } from './host-record.js';
import { withErrorCode } from '@ssh-central/ipc-contracts';

/** Vom IPC-Handler aufgelöster Host (mit Vault-Referenzen). */
export type ResolvedHostInput = Omit<Host, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

export interface HostStoreOptions {
  /** hosts.json frueherer Versionen. Enthaelt nur noch Hosts, die keinem Tresor zugeordnet sind. */
  legacyPath: string;
  /** Geraetelokaler Zustand je Host (zuletzt verwendetes SFTP-Verzeichnis). */
  localStatePath: string;
  /** Der gerade AKTIVE Tresor (wechselt mit der Datenbank). */
  activeVault: () => KdbxVault;
  /** Zahl der vorhandenen Tresor-Dateien. */
  countVaults: () => Promise<number>;
  log: Pick<Console, 'warn' | 'error'>;
}

/** Eintrag aus hosts.json. `host` fehlt, wenn er nicht lesbar ist; `raw` bleibt trotzdem erhalten. */
interface LegacyEntry {
  raw: unknown;
  host?: Host;
}

type LocalState = Record<string, { lastSftpDir?: string }>;

/**
 * Hosts der App. Sie liegen im aktiven Tresor und reisen mit der .kdbx auf andere Geraete. Bei
 * gesperrtem Tresor gibt es keine Hosts; hier wird deshalb nichts aus dem Tresor zwischengespeichert.
 *
 * Hosts aus der hosts.json frueherer Versionen uebernimmt `importLegacyHosts()` nach dem Entsperren.
 * Was sich keinem Tresor zuordnen laesst, bleibt dort und weiterhin sichtbar und nutzbar.
 */
export class HostStore {
  private legacy: LegacyEntry[] = [];
  /** false: hosts.json ist nicht lesbar und darf nicht ueberschrieben werden. */
  private isLegacyWritable = true;
  private localState: LocalState = {};
  private readonly queue = new SerialQueue();

  constructor(private readonly options: HostStoreOptions) {}

  async load(): Promise<void> {
    await this.readLegacy();
    this.localState = await this.readLocalState();
  }

  /** Hosts des entsperrten Tresors plus noch nicht zugeordnete aus hosts.json. Gesperrt: leer. */
  list(): Host[] {
    if (!this.options.activeVault().isUnlocked) {
      return [];
    }
    const hosts = this.vaultHosts();
    for (const { host } of this.legacy) {
      if (host && host.updatedAt > (hosts.get(host.id)?.updatedAt ?? -1)) {
        hosts.set(host.id, host);
      }
    }
    return [...hosts.values()].map((host) => {
      const lastSftpDir = this.localState[host.id]?.lastSftpDir ?? host.lastSftpDir;
      return lastSftpDir ? { ...host, lastSftpDir } : host;
    });
  }

  getById(id: string): Host | undefined {
    return this.list().find((host) => host.id === id);
  }

  /** Der Fingerprint gilt nur fuer Adresse und Port; `input` kann ihn weder setzen noch erhalten. */
  upsert(input: ResolvedHostInput, resetHostKey = false): Promise<Host> {
    return this.enqueue(async () => {
      const vault = this.requireVault();
      const existing = input.id ? this.getById(input.id) : undefined;
      if (input.id && !existing) {
        throw new Error(withErrorCode('Host nicht gefunden.', 'host.missing'));
      }
      const id = existing?.id ?? randomUUID();
      const now = Date.now();
      let saved: Host | undefined;
      const apply = (base: Host | undefined): Host => {
        const isSameServer = base?.host === input.host && base.port === input.port;
        const fingerprint = isSameServer && !resetHostKey ? base.fingerprint : undefined;
        saved = { ...base, ...input, id, fingerprint, createdAt: base?.createdAt ?? now, updatedAt: now };
        return saved;
      };

      const legacy = this.findLegacy(id);
      if (legacy?.host && !(await this.belongsToVault(legacy.host, vault))) {
        await this.updateLegacy(id, apply);
      } else {
        // Auf dem Stand inklusive der Aenderungen anderer Geraete aufsetzen.
        const stored = await vault.saveHosts(() => [toHostRecord(apply(this.getById(id) ?? existing))]);
        if (!stored.includes(id)) {
          throw new VaultError(
            withErrorCode(
              'Der Host-Eintrag im Tresor ist nicht lesbar und wurde nicht überschrieben.',
              'host.unreadable',
            ),
          );
        }
        await this.dropLegacyQuietly(new Set([id]));
      }
      return saved!;
    });
  }

  remove(request: HostDeleteRequest): Promise<void> {
    return this.enqueue(async () => {
      await this.requireVault().deleteHost(request.id);
      if (this.findLegacy(request.id)) {
        await this.dropLegacy(new Set([request.id]));
      }
      if (this.localState[request.id]) {
        delete this.localState[request.id];
        await this.writeLocalState();
      }
    });
  }

  /** Speichert den TOFU-Host-Key-Fingerprint - nur beim ersten Connect (Trust-on-first-use). */
  async setFingerprint(id: string, fingerprint: string): Promise<void> {
    const needsFingerprint = (): boolean => {
      const host = this.getById(id);
      return host !== undefined && !host.fingerprint;
    };
    if (!needsFingerprint()) {
      return;
    }
    await this.enqueue(async () => {
      if (!needsFingerprint()) {
        return;
      }
      if (this.findLegacy(id)) {
        await this.updateLegacy(id, (host) => ({ ...host, fingerprint }));
        return;
      }
      await this.requireVault().saveHosts(() => {
        const host = this.vaultHosts().get(id);
        return host && !host.fingerprint ? [toHostRecord({ ...host, fingerprint })] : [];
      });
    });
  }

  /** Merkt das zuletzt im SFTP-Fenster angezeigte Verzeichnis - nur auf diesem Geraet, nie im Tresor. */
  async persistLastSftpDir(id: string, dir: string): Promise<void> {
    const host = this.getById(id);
    if (!host || host.lastSftpDir === dir || !dir) {
      return;
    }
    this.localState[id] = { ...this.localState[id], lastSftpDir: dir };
    await this.enqueue(() => this.writeLocalState());
  }

  /**
   * Uebernimmt die Hosts aus hosts.json, die zum gerade entsperrten Tresor gehoeren. Wirft nie: bei
   * einem Fehler bleiben sie in hosts.json und sichtbar, der naechste Unlock versucht es erneut.
   *
   * Reihenfolge fuer Absturzsicherheit: Tresor speichern, dann Sicherung anlegen, dann hosts.json
   * kuerzen. Ein Abbruch dazwischen hinterlaesst einen Host hoechstens doppelt, nie gar nicht.
   */
  async importLegacyHosts(): Promise<void> {
    try {
      await this.enqueue(() => this.runLegacyImport());
    } catch (error) {
      this.options.log.error('[hosts] Uebernahme aus hosts.json fehlgeschlagen:', describe(error));
    }
  }

  private async runLegacyImport(): Promise<void> {
    const vault = this.requireVault();
    const unreadable = vault.countUnreadableHosts();
    if (unreadable > 0) {
      this.options.log.warn(
        `[hosts] ${unreadable} Host-Eintraege im Tresor sind nicht lesbar und bleiben unveraendert.`,
      );
    }

    await this.readLegacy();
    const candidates: Host[] = [];
    for (const { host } of this.legacy) {
      if (host && (await this.belongsToVault(host, vault))) {
        candidates.push(host);
      }
    }
    if (candidates.length === 0) {
      return;
    }

    await this.keepLastSftpDirs(candidates);
    // Bereits erledigt: im Tresor gleich neu oder neuer, oder dort spaeter geloescht.
    const settled = new Set<string>();
    const stored = await vault.saveHosts((current) => {
      const existing = new Map(current.map((record) => [record.id, parseHost(record.data)]));
      return candidates
        .filter((host) => {
          if (existing.has(host.id)) {
            const inVault = existing.get(host.id);
            if (inVault && inVault.updatedAt >= host.updatedAt) {
              settled.add(host.id);
            }
            // Vorhanden, aber unlesbar: nicht ueberschreiben, Host bleibt in hosts.json.
            return inVault !== undefined && inVault.updatedAt < host.updatedAt;
          }
          if ((vault.hostDeletedAt(host.id) ?? -1) >= host.updatedAt) {
            settled.add(host.id);
            return false;
          }
          return true;
        })
        .map(toHostRecord);
    });
    await this.dropLegacy(new Set([...settled, ...stored]));
  }

  /** Gehoert ein Host aus hosts.json zu diesem Tresor? */
  private async belongsToVault(host: Host, vault: KdbxVault): Promise<boolean> {
    const record = vault.listHosts().find((candidate) => candidate.id === host.id);
    if (record) {
      return parseHost(record.data) !== undefined;
    }
    const refs = Object.values(host.secrets) as string[];
    return refs.length === 0 || refs.some((ref) => vault.knowsEntry(ref)) || (await this.options.countVaults()) <= 1;
  }

  private vaultHosts(): Map<string, Host> {
    const hosts = new Map<string, Host>();
    for (const record of this.options.activeVault().listHosts()) {
      const host = parseHost(record.data);
      if (host) {
        hosts.set(host.id, host);
      }
    }
    return hosts;
  }

  private requireVault(): KdbxVault {
    const vault = this.options.activeVault();
    if (!vault.isUnlocked) {
      throw new VaultError(withErrorCode('Der Tresor muss entsperrt sein.', 'vault.locked'));
    }
    return vault;
  }

  /** Alle Aenderungen laufen nacheinander: hosts.json und Tresor bleiben zueinander passend. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    return this.queue.run('hosts', task);
  }

  // ------------------------------------------------------------------ hosts.json

  private findLegacy(id: string): LegacyEntry | undefined {
    return this.legacy.find(({ host }) => host?.id === id);
  }

  private async readLegacy(): Promise<void> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.options.legacyPath, 'utf8')) as unknown;
      if (!Array.isArray(parsed)) {
        throw new Error('Keine Liste.');
      }
      this.legacy = parsed.map((raw) => ({ raw, host: parseHost(raw) }));
      this.isLegacyWritable = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.legacy = [];
        this.isLegacyWritable = true;
        return;
      }
      // Bereits geladene Hosts bleiben sichtbar; die Datei fasst danach niemand mehr an.
      this.isLegacyWritable = false;
      const reason = (error as NodeJS.ErrnoException).code ?? 'ungueltiges Format';
      this.options.log.error(`[hosts] hosts.json ist nicht lesbar und bleibt unveraendert (${reason}).`);
    }
  }

  private async updateLegacy(id: string, change: (host: Host) => Host): Promise<void> {
    await this.writeLegacy(
      this.legacy.map((entry) => {
        if (entry.host?.id !== id) {
          return entry;
        }
        const host = change(entry.host);
        return { raw: host, host };
      }),
    );
  }

  /** Entfernt uebernommene Hosts; vorher entsteht einmalig eine Sicherung der urspruenglichen Datei. */
  private async dropLegacy(ids: ReadonlySet<string>): Promise<void> {
    const remaining = this.legacy.filter(({ host }) => !host || !ids.has(host.id));
    if (remaining.length === this.legacy.length) {
      return;
    }
    try {
      await fs.copyFile(this.options.legacyPath, `${this.options.legacyPath}.backup`, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
    await this.writeLegacy(remaining);
  }

  /** Der Host ist sicher im Tresor; scheitert nur das Aufraeumen, holt es der naechste Unlock nach. */
  private async dropLegacyQuietly(ids: ReadonlySet<string>): Promise<void> {
    try {
      await this.dropLegacy(ids);
    } catch (error) {
      this.options.log.error('[hosts] hosts.json konnte nicht aktualisiert werden:', describe(error));
    }
  }

  private async writeLegacy(entries: LegacyEntry[]): Promise<void> {
    if (!this.isLegacyWritable) {
      throw new Error('hosts.json ist nicht lesbar und wird nicht überschrieben.');
    }
    await writeJson(
      this.options.legacyPath,
      entries.map(({ raw }) => raw),
    );
    this.legacy = entries;
  }

  // ------------------------------------------------------------------ geraetelokaler Zustand

  private async readLocalState(): Promise<LocalState> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.options.localStatePath, 'utf8')) as unknown;
      const entries = Object.entries((parsed ?? {}) as Record<string, { lastSftpDir?: unknown } | null>);
      return Object.fromEntries(
        entries.flatMap(([id, state]) =>
          typeof state?.lastSftpDir === 'string' ? [[id, { lastSftpDir: state.lastSftpDir }]] : [],
        ),
      );
    } catch {
      // Fehlt oder beschaedigt: es geht nur ein Komfort-Merker verloren.
      return {};
    }
  }

  private async keepLastSftpDirs(hosts: Host[]): Promise<void> {
    const unsaved = hosts.filter((host) => host.lastSftpDir && !this.localState[host.id]?.lastSftpDir);
    if (unsaved.length > 0) {
      for (const { id, lastSftpDir } of unsaved) {
        this.localState[id] = { lastSftpDir };
      }
      await this.writeLocalState();
    }
  }

  private writeLocalState(): Promise<void> {
    return writeJson(this.options.localStatePath, this.localState);
  }
}

/** Schreibt atomar (tmp + rename), damit ein Abbruch keine halbe Datei hinterlaesst. */
async function writeJson(filePath: string, value: unknown): Promise<void> {
  const tmp = `${filePath}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', flush: true });
  await renameWithRetry(tmp, filePath);
}

/** Fehlertext fuers Protokoll: nur Meldung und Code, nie Host-Daten. */
function describe(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return `${code ? `[${code}] ` : ''}${error instanceof Error ? error.message : String(error)}`;
}
