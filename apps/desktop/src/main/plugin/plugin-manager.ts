import { createRequire } from 'node:module';
import { promises as fs, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import log from 'electron-log';
import {
  isPluginPermission,
  PLUGIN_OPTIONS_DEFAULTS,
  PLUGIN_PERMISSIONS,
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
} from '@ssh-central/ipc-contracts';
import type { HostConnectionConfig } from '@ssh-central/ssh-core';
import { extractZip } from './unzip.js';
import { assertPluginId, isValidPluginId, resolvePluginDir, resolvePluginEntry } from './plugin-id.js';
import { primeShellSession, runShellCommand, type ShellSessionChannel } from './shell-session.js';
import type {
  ConnectionConfigMiddleware,
  DialogKind,
  IpcSenderInfo,
  LoadedPlugin,
  PluginApi,
  PluginEventListener,
  PluginManifest,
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
  /** Oeffnet ein SFTP-Fenster (Dateimanager) fuer den Host. */
  openSftpWindow(hostId: string): Promise<{ id: string }>;
  dialog(request: Omit<PluginDialogRequest, 'plugin'>, plugin: string): Promise<string | boolean | null>;
  emitToUi(push: { plugin: string; channel: string; payload: unknown }): void;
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

/** Ergebnis eines Plugin-Manifests, nachdem alle externen Felder validiert wurden. */
interface ValidatedManifest {
  name: string;
  version: string;
  description?: string;
  main: string;
  uiEntry?: string;
  tabs: { id: string; label: string }[];
  requestedPermissions: PluginPermission[];
  enabled: boolean;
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
  private shellSessions = new Map<string, { plugin: string; queue: Promise<unknown> }>();

  constructor(
    private readonly pluginsDir: string,
    private readonly services: PluginServices,
  ) {}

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
    }));
  }

  /** Plugin-Logs abrufen (optional gefiltert nach Plugin-ID). */
  getLogs(plugin?: string): PluginLogEntry[] {
    return plugin ? this.logs.filter((l) => l.plugin === plugin) : [...this.logs];
  }

  async loadAll(): Promise<void> {
    this.reset();
    await fs.mkdir(this.pluginsDir, { recursive: true });
    const entries = await fs.readdir(this.pluginsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) {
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
   * 4. Bestehende Installation beiseite legen (rename), Staging an die Zielstelle rename.
   * 5. Bei Fehler wird der alte Stand zurueckgerollt; erst nach Erfolg wird er geloescht.
   *
   * Damit kann eine ungueltige oder fehlschlagende Installation weder das Ziel verlassen
   * noch eine vorhandene Installation beschaedigen.
   */
  async installFromZip(zipPath: string): Promise<void> {
    await fs.mkdir(this.pluginsDir, { recursive: true });
    const workDir = join(this.pluginsDir, `.install-${randomUUID()}`);
    let stagedDir: string | null = null;
    try {
      await extractZip(zipPath, workDir);
      const unpackedDir = await this.findPluginDir(workDir);
      const manifest = await this.readValidatedManifest(unpackedDir);
      if (!manifest) {
        throw new Error('Kein gueltiges Plugin-Manifest (package.json) im Archiv gefunden.');
      }
      // Zielpfad entsteht AUSSCHLIESSLICH aus der validierten ID (kein Rohtext aus dem ZIP).
      const target = resolvePluginDir(this.pluginsDir, manifest.name);
      stagedDir = join(this.pluginsDir, `.staged-${randomUUID()}`);
      await fs.cp(unpackedDir, stagedDir, { recursive: true });
      await this.replacePluginDir(target, stagedDir);
      stagedDir = null;
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
      if (stagedDir) {
        await fs.rm(stagedDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async uninstall(name: string): Promise<void> {
    const target = resolvePluginDir(this.pluginsDir, name);
    this.disposePlugin(name);
    this.dropPluginCaches(name);
    await fs.rm(target, { recursive: true, force: true });
    await fs.rm(this.secretPath(name), { force: true }).catch(() => {});
    await this.revokeAllPermissions(name);
    await this.revokeApproval(name);
    await this.revokeOptions(name);
  }

  async setEnabled(name: string, enabled: boolean): Promise<void> {
    const dir = resolvePluginDir(this.pluginsDir, name);
    const manifestPath = join(dir, 'package.json');
    const manifest = await this.readManifest(dir);
    if (!manifest) {
      throw new Error('Manifest nicht aenderbar.');
    }
    manifest.sshCentral = { ...(manifest.sshCentral ?? {}), enabled };
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    await this.loadAll();
  }

  async clearPluginData(name: string): Promise<void> {
    const dir = resolvePluginDir(this.pluginsDir, name);
    this.dropPluginCaches(name);
    await fs.rm(join(dir, 'data'), { recursive: true, force: true }).catch(() => {});
    await fs.rm(this.secretPath(name), { force: true }).catch(() => {});
  }

  // ------------------------------------------------------------ Hooks & Events

  async resolveConnectionConfig(
    host: Host,
    buildBase: () => Promise<HostConnectionConfig>,
  ): Promise<HostConnectionConfig> {
    let index = 0;
    const next = async (): Promise<HostConnectionConfig> => {
      const mw = this.configMiddlewares[index++];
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
    if (!entry) throw new Error(`Tab "${plugin}:${tabId}" nicht gefunden.`);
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

  async secretSet(name: string, key: string, value: string): Promise<void> {
    // ID zuerst validieren: eine ungueltige ID wird abgelehnt, bevor irgendein
    // Keystore-Zugriff (oder eine Dateisystem-Operation) stattfindet.
    assertPluginId(name);
    const safe = this.getSafeStorage();
    if (!safe?.isEncryptionAvailable()) throw new Error('System-Keystore nicht verfuegbar.');
    if (this.isInsecureStorageBackend(safe)) {
      // Electron faellt auf Linux ohne Keyring auf das Backend "basic_text" zurueck: der
      // "Schluessel" steckt dann im Klartext im Chromium-Code, die Datei ist praktisch
      // ungeschuetzt. Lieber laut scheitern als still unsicher speichern.
      throw new Error('System-Keystore bietet keine Verschluesselung (Backend "basic_text").');
    }
    const data = await this.readSecrets(name);
    data[key] = safe.encryptString(value).toString('base64');
    await this.writeSecrets(name, data);
  }
  async secretGet(name: string, key: string): Promise<string | undefined> {
    assertPluginId(name);
    const safe = this.getSafeStorage();
    if (!safe?.isEncryptionAvailable()) return undefined;
    if (this.isInsecureStorageBackend(safe)) {
      log.warn('[plugins] Keystore-Backend "basic_text" aktiv - Secrets sind nicht geschuetzt.');
      return undefined;
    }
    const data = await this.readSecrets(name);
    const enc = data[key];
    if (!enc) return undefined;
    try {
      return safe.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      return undefined;
    }
  }
  async secretDelete(name: string, key: string): Promise<void> {
    const data = await this.readSecrets(name);
    delete data[key];
    await this.writeSecrets(name, data);
  }
  async secretList(name: string): Promise<string[]> {
    return Object.keys(await this.readSecrets(name));
  }

  async storageSet(name: string, key: string, value: string): Promise<void> {
    const data = await this.readStorage(name);
    data[key] = value;
    await this.writeStorage(name, data);
  }
  async storageGet(name: string, key: string): Promise<string | undefined> {
    return (await this.readStorage(name))[key];
  }
  async storageDelete(name: string, key: string): Promise<void> {
    const data = await this.readStorage(name);
    delete data[key];
    await this.writeStorage(name, data);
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
  private async requirePermission(name: string, permission: PluginPermission): Promise<void> {
    if (this.permissionsFor(name).includes(permission)) {
      return;
    }
    if (this.optionsFor(name).autoApprovePermissions) {
      await this.grantPermission(name, permission);
      log.info(`[plugins] Berechtigung "${permission}" fuer "${name}" automatisch erteilt (Auto-Freigabe aktiv).`);
      return;
    }
    const key = `${name}:${permission}`;
    let pending = this.pendingPermissionPrompts.get(key);
    if (!pending) {
      pending = this.askPermission(name, permission).finally(() => this.pendingPermissionPrompts.delete(key));
      this.pendingPermissionPrompts.set(key, pending);
    }
    if (!(await pending)) {
      throw new Error(`Berechtigung "${permission}" wurde verweigert.`);
    }
  }

  /** Zeigt den Zustimmungs-Dialog und speichert eine Zustimmung dauerhaft. */
  private async askPermission(name: string, permission: PluginPermission): Promise<boolean> {
    const granted = await this.services.dialog(
      {
        kind: 'confirm',
        title: 'Plugin-Berechtigung angefragt',
        message: `Das Plugin "${name}" moechte auf "${permission}" zugreifen. Erlauben?`,
        okLabel: 'Erlauben',
        cancelLabel: 'Verweigern',
      },
      name,
    );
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
  async approve(name: string): Promise<void> {
    const plugin = this.loaded.find((p) => p.name === name);
    if (!plugin) {
      throw new Error(`Plugin "${name}" ist nicht installiert.`);
    }
    const all = this.readConsent();
    all[plugin.name] = { requested: [...plugin.requestedPermissions] };
    await this.writeConsent(all);
    plugin.approved = true;
  }

  /** Verweigert die Freigabe dauerhaft: Code bleibt ungeladen, alle Rechte werden entzogen. */
  async deny(name: string): Promise<void> {
    await this.revokeApproval(name);
    await this.revokeAllPermissions(name);
    const plugin = this.loaded.find((p) => p.name === name);
    if (plugin) plugin.approved = false;
  }

  private async revokeApproval(name: string): Promise<void> {
    const all = this.readConsent();
    if (all[name]) {
      delete all[name];
      await this.writeConsent(all);
    }
  }

  /** true, wenn eine Zustimmung fuer GENAU die aktuell angeforderten Berechtigungen vorliegt. */
  private async hasConsent(name: string, requested: PluginPermission[]): Promise<boolean> {
    const all = this.readConsent();
    let consent = all[name];
    if (!consent) {
      // Migration bestehender Installationen: gab es bereits erteilte Berechtigungen, aber noch
      // keine Freigabe (aeltere App-Version), wird der aktuelle Manifest-Stand einmalig
      // uebernommen. Sonst waeren bestehende Plugins nach dem Update ploetzlich inaktiv.
      if (!(name in this.readPermissions())) {
        return false;
      }
      consent = { requested: [...requested] };
      all[name] = consent;
      await this.writeConsent(all);
    }
    const a = [...new Set(consent.requested)].sort();
    const b = [...new Set(requested)].sort();
    return a.length === b.length && a.every((p, i) => p === b[i]);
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
  private requireShellSession(name: string, sessionId: string): { plugin: string; queue: Promise<unknown> } {
    const entry = this.shellSessions.get(sessionId);
    if (!entry || entry.plugin !== name) {
      throw new Error('Shell-Session nicht gefunden oder gehoert nicht zu diesem Plugin.');
    }
    return entry;
  }

  private disposePlugin(name: string): void {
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
  }

  private async loadDir(dir: string): Promise<void> {
    let manifest: ValidatedManifest | null;
    try {
      manifest = await this.readValidatedManifest(dir);
    } catch (err) {
      log.warn(`[plugins] Manifest in "${dir}" ist ungueltig - wird ignoriert:`, err);
      return;
    }
    if (!manifest) return;

    const plugin: LoadedPlugin = {
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      dir,
      enabled: manifest.enabled,
      tabs: manifest.tabs,
      hasUi: Boolean(manifest.uiEntry),
      uiEntry: manifest.uiEntry,
      requestedPermissions: manifest.requestedPermissions,
      approved: false,
      session: new Map(),
    };
    plugin.approved = await this.hasConsent(plugin.name, plugin.requestedPermissions);
    // Deaktivierte Plugins werden trotzdem gelistet (damit man sie wieder aktivieren kann),
    // aber NICHT registriert (keine Hooks/Tabs/Events/IPC) - nur `loaded` wird gefuellt.
    this.loaded.push(plugin);
    if (!plugin.enabled) return;

    // Ohne Zustimmung wird KEIN Plugin-Code ausgefuehrt: Plugin-Logik laeuft mit Node-Rechten
    // im Main-Process, die SDK-Berechtigungen sind keine Sandbox davor.
    if (!plugin.approved) {
      log.warn(`[plugins] "${plugin.name}" ist nicht freigegeben - Code wird nicht geladen.`);
      return;
    }

    let mainPath: string;
    try {
      mainPath = resolvePluginEntry(dir, manifest.main, 'main');
    } catch (err) {
      log.error(`[plugins] Ungueltiger main-Pfad in "${manifest.name}":`, err);
      return;
    }
    if (!(await this.exists(mainPath))) return;
    try {
      // Interop: CommonJS (`module.exports = { register }`) UND ESM/esbuild-Interop
      // (`module.exports = { default: { register } }`) unterstuetzen.
      const raw = requireShim(mainPath) as PluginModule & { default?: PluginModule };
      const mod = typeof raw?.register === 'function' ? raw : (raw?.default ?? raw);
      if (typeof mod?.register !== 'function') return;
      const api = this.buildApi(plugin);
      mod.register(api);
      if (typeof mod.dispose === 'function') {
        plugin.dispose = () => mod.dispose?.(api);
      }
    } catch (err) {
      log.error(`[plugins] Laden von "${manifest.name}" fehlgeschlagen:`, err);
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

    // Beide Signaturen: globaler Listener (channel, payload) UND channel-spezifischer Listener.
    const onEvent = (first: PluginEventListener | string, second?: (payload: unknown) => void): void => {
      if (typeof first === 'string') {
        if (typeof second !== 'function') {
          throw new Error(`events.on("${first}") benoetigt eine Listener-Funktion.`);
        }
        this.eventListeners.push({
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
      this.eventListeners.push({ name, fn: first });
    };

    const api: PluginApi = {
      meta: { id: () => name },
      log: {
        info: (m) => this.captureLog(name, 'info', m),
        warn: (m) => this.captureLog(name, 'warn', m),
        error: (m) => this.captureLog(name, 'error', m),
      },
      hooks: {
        resolveConnectionConfig: (handler) => this.configMiddlewares.push({ name, handler }),
      },
      events: {
        on: onEvent as PluginApi['events']['on'],
      },
      tabs: {
        register: (tab, provider) => {
          this.tabProviders.set(`${name}:${tab.id}`, { provider, url: uiUrl });
          if (!plugin.tabs.some((t) => t.id === tab.id)) plugin.tabs.push(tab);
        },
        onFocus: (listener) => this.tabFocusListeners.set(name, listener),
      },
      ipc: {
        handle: (channel, handler) => this.ipcHandlers.set(`${IPC_PREFIX}${name}:${channel}`, handler as never),
        on: (channel, handler) => this.ipcListeners.set(`${IPC_PREFIX}${name}:${channel}`, handler),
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
        set: (k, v) => this.secretSet(name, k, v),
        get: (k) => this.secretGet(name, k),
        delete: (k) => this.secretDelete(name, k),
        list: () => this.secretList(name),
      },
      storage: {
        get: (k) => this.storageGet(name, k),
        set: (k, v) => this.storageSet(name, k, v),
        delete: (k) => this.storageDelete(name, k),
        dir: async () => this.storageDir(name),
        clear: () => this.clearPluginData(name),
      },
      session: {
        get: (k) => plugin.session.get(k),
        set: (k, v) => void plugin.session.set(k, v),
        delete: (k) => void plugin.session.delete(k),
      },
      permissions: {
        list: async () => this.permissionsFor(name),
        onChanged: (listener) => this.permissionListeners.set(name, listener),
      },
      services: {
        hosts: {
          list: async () => {
            await this.requirePermission(name, 'hosts');
            return this.services.hosts();
          },
          get: async (hostId) => {
            await this.requirePermission(name, 'hosts');
            return this.services.hosts().find((host) => host.id === hostId);
          },
        },
      },
      settings: {
        getAll: async () => {
          await this.requirePermission(name, 'settings');
          return {
            user: this.services.getUserSettings(),
            vault: this.services.getVaultSettings(),
          };
        },
      },
      ssh: {
        exec: async (hostId, command, opts) => {
          await this.requirePermission(name, 'exec');
          const target = requireNonEmptyString(hostId, 'hostId');
          const cmd = requireNonEmptyString(command, 'command');
          const timeoutMs = resolveExecTimeout(opts?.timeoutMs);
          const stdin = resolveStdin(opts?.stdin);
          return this.services.exec(target, cmd, timeoutMs, stdin);
        },
        listSessions: async () => {
          await this.requirePermission(name, 'terminal');
          return this.services.listSessions();
        },
        openSession: async (hostId) => {
          await this.requirePermission(name, 'terminal');
          const target = requireNonEmptyString(hostId, 'hostId');
          const { sessionId } = await this.services.openTerminal(target);
          this.shellSessions.set(sessionId, { plugin: name, queue: Promise.resolve() });
          // Shell fuer Tool-Ausgaben einrichten (Echo/Prompt aus); Ergebnis wird verworfen.
          await primeShellSession(shellChannel, sessionId);
          return { sessionId };
        },
        run: async (sessionId, command, opts) => {
          await this.requirePermission(name, 'terminal');
          const sid = requireNonEmptyString(sessionId, 'sessionId');
          const entry = this.requireShellSession(name, sid);
          const cmd = requireNonEmptyString(command, 'command');
          const timeoutMs = resolveExecTimeout(opts?.timeoutMs);
          // Aufrufe auf derselben Session serialisieren (sonst wuerden sich Marker vermischen).
          const run = entry.queue.then(() => runShellCommand(shellChannel, sid, cmd, timeoutMs));
          entry.queue = run.then(
            () => undefined,
            () => undefined,
          );
          return run;
        },
        closeSession: async (sessionId) => {
          await this.requirePermission(name, 'terminal');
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
          await this.requirePermission(name, 'terminal');
          const target = requireNonEmptyString(hostId, 'hostId');
          return this.services.openTerminal(target, o?.command);
        },
        write: async (sessionId, data) => {
          await this.requirePermission(name, 'terminal');
          return this.services.writeTerminal(sessionId, data);
        },
        resize: async (sessionId, cols, rows) => {
          await this.requirePermission(name, 'terminal');
          return this.services.resizeTerminal(sessionId, cols, rows);
        },
        close: async (sessionId) => {
          await this.requirePermission(name, 'terminal');
          return this.services.closeTerminal(sessionId);
        },
      },
      sftp: {
        upload: async (hostId, local, remote) => {
          await this.requirePermission(name, 'sftp');
          return this.services.sftpTransfer('upload', hostId, local, remote);
        },
        download: async (hostId, local, remote) => {
          await this.requirePermission(name, 'sftp');
          return this.services.sftpTransfer('download', hostId, local, remote);
        },
        cancel: async (id) => {
          await this.requirePermission(name, 'sftp');
          return this.services.sftpCancel(id);
        },
        list: async (hostId, path) => {
          await this.requirePermission(name, 'sftp');
          return this.services.sftpList(requireNonEmptyString(hostId, 'hostId'), requireNonEmptyString(path, 'path'));
        },
        stat: async (hostId, path) => {
          await this.requirePermission(name, 'sftp');
          return this.services.sftpStat(requireNonEmptyString(hostId, 'hostId'), requireNonEmptyString(path, 'path'));
        },
        mkdir: async (hostId, path) => {
          await this.requirePermission(name, 'sftp');
          return this.services.sftpMkdir(requireNonEmptyString(hostId, 'hostId'), requireNonEmptyString(path, 'path'));
        },
        rename: async (hostId, oldPath, newPath) => {
          await this.requirePermission(name, 'sftp');
          return this.services.sftpRename(
            requireNonEmptyString(hostId, 'hostId'),
            requireNonEmptyString(oldPath, 'oldPath'),
            requireNonEmptyString(newPath, 'newPath'),
          );
        },
        remove: async (hostId, path, opts) => {
          await this.requirePermission(name, 'sftp');
          return this.services.sftpRemove(
            requireNonEmptyString(hostId, 'hostId'),
            requireNonEmptyString(path, 'path'),
            resolveRecursive(opts?.recursive),
          );
        },
        readFile: async (hostId, path, opts) => {
          await this.requirePermission(name, 'sftp');
          return this.services.sftpReadFile(
            requireNonEmptyString(hostId, 'hostId'),
            requireNonEmptyString(path, 'path'),
            resolveEncoding(opts?.encoding),
          );
        },
        writeFile: async (hostId, path, data, opts) => {
          await this.requirePermission(name, 'sftp');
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
          await this.requirePermission(name, 'windows');
          // Relative URL -> gegen die plugin://-Origin des Plugins aufloesen, sonst
          // laedt das Fenster gegen app:// und zeigt "Bad request".
          const resolved = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : `plugin://${name}/${url.replace(/^\/+/, '')}`;
          return this.services.openWindow(resolved, o);
        },
        closePanel: async (id) => {
          await this.requirePermission(name, 'windows');
          return this.services.closeWindow(id);
        },
        openTerminal: async (hostId, o) => {
          await this.requirePermission(name, 'terminal');
          await this.requirePermission(name, 'windows');
          return this.services.openTerminalWindow(hostId, o?.command);
        },
        openSftp: async (hostId) => {
          await this.requirePermission(name, 'sftp');
          await this.requirePermission(name, 'windows');
          return this.services.openSftpWindow(hostId);
        },
        closeWindow: async (id) => {
          await this.requirePermission(name, 'windows');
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
    // Ausserhalb von Electron (Vitest/Node) wuerde `require('electron')` das
    // Electron-Binary nachladen (electron/index.js) - der Keystore ist dort
    // ohnehin nicht verfuegbar. `process.versions.electron` existiert nur im
    // Electron-Prozess und verhindert den ungewollten Download.
    if (!process.versions.electron) {
      return undefined;
    }
    try {
      const electron = requireShim('electron') as typeof import('electron');
      return electron.safeStorage;
    } catch {
      return undefined;
    }
  }

  /**
   * Linux ohne Keyring: Electron meldet dann das Backend `basic_text`, bei dem der
   * Schluessel fest im Chromium-Code steht (kein Schutz). Andere Plattformen/Backends
   * kennen `getSelectedStorageBackend` nicht und gelten als sicher.
   */
  private isInsecureStorageBackend(safe: Electron.SafeStorage): boolean {
    const readBackend = (safe as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend;
    if (typeof readBackend !== 'function') {
      return false;
    }
    try {
      return readBackend.call(safe) === 'basic_text';
    } catch {
      return false;
    }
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
    await fs.mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fs.rename(tmp, p);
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
    await fs.mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fs.rename(tmp, p);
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
    await fs.mkdir(this.pluginsDir, { recursive: true });
    const tmp = `${this.permissionsPath()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fs.rename(tmp, this.permissionsPath());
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
    await fs.mkdir(this.pluginsDir, { recursive: true });
    const tmp = `${this.optionsPath()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fs.rename(tmp, this.optionsPath());
  }

  private consentPath(): string {
    return join(this.pluginsDir, 'consent.json');
  }
  /**
   * Liest die gespeicherten Freigaben (nur lesend). Die Migration bestehender
   * Berechtigungsdaten passiert in `hasConsent` beim ersten Kontakt mit dem Plugin.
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
    await fs.mkdir(this.pluginsDir, { recursive: true });
    const tmp = `${this.consentPath()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fs.rename(tmp, this.consentPath());
  }

  private async readManifest(dir: string): Promise<PluginManifest | null> {
    try {
      return JSON.parse(await fs.readFile(join(dir, 'package.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  /**
   * Liest das Manifest und validiert jedes extern beeinflussbare Feld zur Laufzeit
   * (TypeScript-Typen sind nur Compile-Zeit). Wirft bei ungueltigen Feldern; ein fehlendes
   * oder kaputtes `package.json` liefert `null`.
   */
  private async readValidatedManifest(dir: string): Promise<ValidatedManifest | null> {
    const raw = await this.readManifest(dir);
    if (!raw || typeof raw !== 'object') return null;
    const name = assertPluginId(raw.name);
    if (typeof raw.version !== 'string' || raw.version.trim() === '') {
      throw new Error('Manifest ohne gueltige "version".');
    }

    const main = raw.main === undefined ? 'index.js' : raw.main;
    resolvePluginEntry(dir, main, 'main');
    const uiEntryRaw = raw.sshCentral?.ui?.entry;
    if (uiEntryRaw !== undefined) {
      // Nur validieren: der Pfad wird spaeter gegen `plugin://` aufgeloest.
      resolvePluginEntry(dir, uiEntryRaw, 'sshCentral.ui.entry');
    }
    const tabs = (Array.isArray(raw.sshCentral?.tabs) ? raw.sshCentral.tabs : []).filter(
      (tab): tab is { id: string; label: string } =>
        Boolean(tab) && typeof tab.id === 'string' && typeof tab.label === 'string',
    );
    return {
      name,
      version: raw.version,
      description: typeof raw.description === 'string' ? raw.description : undefined,
      main: typeof main === 'string' ? main : 'index.js',
      uiEntry: typeof uiEntryRaw === 'string' ? uiEntryRaw : undefined,
      tabs,
      requestedPermissions: requestedPermissionsFromManifest(raw),
      enabled: raw.sshCentral?.enabled !== false,
    };
  }

  /**
   * Legt den Staging-Ordner an die Zielstelle: vorhandene Installation wird zuerst nur
   * umbenannt (nicht geloescht), danach wird der neue Stand platziert. Schlaegt das fehl,
   * wird der alte Stand zurueckgerollt.
   */
  private async replacePluginDir(target: string, stagedDir: string): Promise<void> {
    const backupDir = join(this.pluginsDir, `.backup-${randomUUID()}`);
    const hadExisting = await this.exists(target);
    if (hadExisting) {
      await fs.rename(target, backupDir);
    }
    try {
      await fs.rename(stagedDir, target);
    } catch (err) {
      if (hadExisting) {
        // Halb angelegte Zielstelle entfernen, dann den alten Stand zurueckholen.
        await fs.rm(target, { recursive: true, force: true }).catch(() => {});
        await fs.rename(backupDir, target).catch(() => {});
      }
      throw err;
    }
    if (hadExisting) {
      await fs
        .rm(backupDir, { recursive: true, force: true })
        .catch((err) => log.warn(`[plugins] Alte Plugin-Version konnte nicht entfernt werden (${backupDir}):`, err));
    }
  }

  private async findPluginDir(root: string): Promise<string> {
    if (await this.exists(join(root, 'package.json'))) return root;
    const entries = await fs.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && (await this.exists(join(root, entry.name, 'package.json')))) {
        return join(root, entry.name);
      }
    }
    throw new Error('Kein package.json im Plugin-Archiv gefunden.');
  }

  private async exists(p: string): Promise<boolean> {
    try {
      await fs.access(p);
      return true;
    } catch {
      return false;
    }
  }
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

/** Liest die vom Manifest ANGEFORDERTEN Berechtigungen (keine Zustimmung, nur Wunschliste). */
function requestedPermissionsFromManifest(manifest: PluginManifest): PluginPermission[] {
  const declared = manifest.sshCentral?.permissions;
  if (!declared || typeof declared !== 'object') {
    return [];
  }
  return PLUGIN_PERMISSIONS.filter((permission) => declared[permission] === true);
}
