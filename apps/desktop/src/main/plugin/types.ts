import type {
  CommandRunResult,
  Host,
  PluginPermission,
  PluginTabData,
  SessionInfo,
  SftpEntry,
  SftpEvent,
  SftpFileEncoding,
  SshEvent,
  UserSettingsValues,
  VaultEvent,
  VaultSettingsValues,
} from '@ssh-central/ipc-contracts';
import type { HostConnectionConfig } from '@ssh-central/ssh-core';
import type { ShellCommandResult } from './shell-session.js';

/** Tab, den ein Plugin zu Hosts/Vault hinzufuegen kann. */
export interface PluginTabDef {
  id: string;
  label: string;
}

/** Manifest eines Plugins (package.json im Plugin-Ordner). */
export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  main?: string;
  type?: unknown;
  repository?: unknown;
  sshCentral?: {
    enabled?: boolean;
    tabs?: PluginTabDef[];
    ui?: { entry: string };
    permissions?: Partial<Record<PluginPermission, boolean>>;
  };
}

/** Von einem Plugin exportiertes Modul (CommonJS: module.exports = { register, dispose }). */
export interface PluginModule {
  register(api: PluginApi): void;
  dispose?(api: PluginApi): void;
}

/** Middleware fuer die Credential-Aufloesung. `next()` fuehrt den restlichen Pfad aus. */
export type ConnectionConfigMiddleware = (
  host: Host,
  next: () => Promise<HostConnectionConfig>,
) => Promise<HostConnectionConfig>;

export type PluginEventListener = (channel: string, payload: unknown) => void;

/** Bekannte Main-Events mit ihren Payload-Typen fuer die typisierte `events.on(channel, …)`-Variante. */
export interface PluginEventMap {
  'ssh:event': SshEvent;
  'sftp:event': SftpEvent;
  'vault:event': VaultEvent;
}

export type PluginEventChannel = keyof PluginEventMap;

export type TabDataProvider = (tabId: string, ctx?: { url?: string }) => Promise<PluginTabData>;

export type TabFocusListener = (event: { type: 'opened' | 'closed' | 'focused' | 'blurred'; tabId: string }) => void;

/** Ipc-Handler: Request/Response. */
export type IpcHandler<TReq = unknown, TRes = unknown> = (req: TReq, sender: IpcSenderInfo) => Promise<TRes>;
export type IpcListener = (req: unknown, sender: IpcSenderInfo) => void;
export interface IpcSenderInfo {
  tabId?: string;
  windowId?: string;
}

export type DialogKind = 'prompt' | 'multiline' | 'secret' | 'confirm' | 'select';

/** Interne API, die ein Plugin in `register(api)` erhaelt. */
export interface PluginApi {
  meta: {
    /** Stabile, eindeutige Plugin-ID (gleich bei Deaktivieren/Entfernen). */
    id(): string;
  };
  log: {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
  };
  hooks: {
    /** Credential-Aufloesung erweitern/ueberschreiben (z.B. eigene Secret-Quelle). */
    resolveConnectionConfig(handler: ConnectionConfigMiddleware): void;
  };
  events: {
    /** Auf alle Main-Events reagieren (channel + payload). */
    on(listener: PluginEventListener): void;
    /** Nur auf einen bestimmten Channel reagieren (typisierter Payload). */
    on<C extends PluginEventChannel>(channel: C, listener: (payload: PluginEventMap[C]) => void): void;
  };
  tabs: {
    /** Einen zusaetzlichen Tab bei Hosts/Vault registrieren. */
    register(tab: PluginTabDef, provider: TabDataProvider): void;
    /** Fokus-/Lebenszyklus-Events des Tabs. */
    onFocus(listener: TabFocusListener): void;
  };
  ipc: {
    /** Request/Response: UI ruft, Plugin antwortet. */
    handle<TReq = unknown, TRes = unknown>(channel: string, handler: IpcHandler<TReq, TRes>): void;
    /** Fire-and-Forget: UI sendet, Plugin verarbeitet. */
    on(channel: string, handler: IpcListener): void;
    /** Push: Plugin sendet eine Nachricht an seine UI. */
    send<T = unknown>(channel: string, payload: T): void;
    /** Streaming: Plugin sendet wiederholte Datenpakete an seine UI. */
    stream<T = unknown>(channel: string, payload: T): void;
  };
  dialog: {
    prompt(opts: { title: string; label?: string; defaultValue?: string }): Promise<string | null>;
    multiline(opts: { title: string; label?: string; defaultValue?: string }): Promise<string | null>;
    secret(opts: { title: string; label?: string }): Promise<string | null>;
    confirm(opts: { title: string; message: string; okLabel?: string; cancelLabel?: string }): Promise<boolean>;
    select(opts: {
      title: string;
      message: string;
      options: { value: string; label: string }[];
    }): Promise<string | null>;
  };
  secrets: {
    /** Verschluesselt speichern (Klartext verlaeuft nie in Logs). */
    set(key: string, value: string): Promise<void>;
    get(key: string): Promise<string | undefined>;
    delete(key: string): Promise<void>;
    list(): Promise<string[]>;
  };
  storage: {
    /** Dauerhaft speichern (ueberlebt Neustarts/Updates), isoliert pro Plugin. */
    get(key: string): Promise<string | undefined>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
    /** Pfad zum persistenten Plugin-Datenverzeichnis. */
    dir(): Promise<string>;
    /** Komplett loeschen (alle Daten + Secrets). */
    clear(): Promise<void>;
  };
  session: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
    delete(key: string): void;
  };
  permissions: {
    /** Aktuell erteilte Faehigkeiten des Plugins. */
    list(): Promise<PluginPermission[]>;
    /** Auf Aenderungen der eigenen Rechte reagieren. */
    onChanged(listener: (perms: PluginPermission[]) => void): void;
  };
  services: {
    hosts: {
      /** Host-Metadaten lesen (Permission 'hosts'). Bei gesperrtem Tresor leer. */
      list(): Promise<Host[]>;
      /** Einen einzelnen Host lesen (Permission 'hosts'). */
      get(hostId: string): Promise<Host | undefined>;
    };
  };
  settings: {
    /** Read-only Snapshot der User- + Vault-Settings (Permission 'settings'). */
    getAll(): Promise<{ user: UserSettingsValues; vault: VaultSettingsValues }>;
  };
  ssh: {
    /**
     * Fuehrt ein nicht-interaktives Kommando auf einem Host aus (Permission 'exec').
     * Ausgabe wird auf ~256 KiB gekappt (`truncated: true`); Timeout Default 30 s, Max 10 min.
     */
    exec(
      hostId: string,
      command: string,
      opts?: {
        /** Timeout in Millisekunden (Default 30 s, Max 10 min). */
        timeoutMs?: number;
        /** Optionaler stdin-Inhalt, der in den Kommando-Stream geschrieben wird. */
        stdin?: string;
      },
    ): Promise<CommandRunResult>;
    /** Listet die aktuell offenen SSH-Sessions (Permission 'terminal'). */
    listSessions(): Promise<SessionInfo[]>;
    /**
     * Oeffnet eine persistente Shell-Session (Permission 'terminal'): Shell-Zustand
     * (`cd`, exportierte Variablen, Aliasse) bleibt ueber `run()`-Aufrufe erhalten.
     */
    openSession(hostId: string): Promise<{ sessionId: string }>;
    /**
     * Fuehrt ein Kommando in einer persistenten Shell-Session aus (Permission 'terminal').
     * Aufrufe auf derselben Session werden nacheinander ausgefuehrt; Timeout Default 30 s, Max 10 min.
     */
    run(
      sessionId: string,
      command: string,
      opts?: {
        timeoutMs?: number;
        /** Zeile, die ein Fenster an der Session vor der Ausgabe anzeigt (z. B. das lesbare Kommando). */
        label?: string;
      },
    ): Promise<ShellCommandResult>;
    /** Schliesst eine persistente Shell-Session (Permission 'terminal'). */
    closeSession(sessionId: string): Promise<void>;
  };
  terminal: {
    /** Oeffnet eine Session (mit `command`: nicht-interaktiv via exec, sonst interaktive Shell). */
    open(hostId: string, opts?: { command?: string }): Promise<{ sessionId: string }>;
    write(sessionId: string, data: string): Promise<void>;
    resize(sessionId: string, cols: number, rows: number): Promise<void>;
    close(sessionId: string): Promise<void>;
  };
  sftp: {
    upload(hostId: string, localPath: string, remotePath: string): Promise<{ id: string }>;
    download(hostId: string, localPath: string, remotePath: string): Promise<{ id: string }>;
    cancel(id: string): Promise<void>;
    /** Verzeichnis auflisten (Permission 'sftp'). */
    list(hostId: string, path: string): Promise<SftpEntry[]>;
    /** Metadaten eines Remote-Pfads (Permission 'sftp'). */
    stat(hostId: string, path: string): Promise<SftpEntry>;
    /** Verzeichnis anlegen (Permission 'sftp'). */
    mkdir(hostId: string, path: string): Promise<void>;
    /** Umbenennen/Verschieben (Permission 'sftp'). */
    rename(hostId: string, oldPath: string, newPath: string): Promise<void>;
    /** Datei oder Verzeichnis entfernen (Permission 'sftp'); `recursive` loescht Verzeichnisse rekursiv. */
    remove(hostId: string, path: string, opts?: { recursive?: boolean }): Promise<void>;
    /** Datei lesen als utf8-Text oder base64 (Permission 'sftp', max. 10 MiB). */
    readFile(hostId: string, path: string, opts?: { encoding?: SftpFileEncoding }): Promise<string>;
    /** Datei schreiben (ueberschreibt) als utf8-Text oder base64 (Permission 'sftp', max. 10 MiB). */
    writeFile(hostId: string, path: string, data: string, opts?: { encoding?: SftpFileEncoding }): Promise<void>;
  };
  windows: {
    openPanel(url: string, opts?: { title?: string; width?: number; height?: number }): Promise<{ id: string }>;
    closePanel(id: string): Promise<void>;
    /** Oeffnet ein Terminal-Fenster fuer eine geteilte Session; `sessionId` ist via api.terminal steuerbar. */
    openTerminal(hostId: string, opts?: { command?: string }): Promise<{ id: string; sessionId: string }>;
    /**
     * Zeigt eine Session aus `api.ssh.openSession` in einem Terminal-Fenster (Permissions 'terminal' + 'windows').
     * Ein bereits offenes Fenster wird wiederverwendet. Eingaben erreichen nur laufende Kommandos (z. B. ein
     * sudo-Passwort). Schliesst der Nutzer das Fenster, endet die Session. `focus` (Default true) holt es nach vorn.
     */
    attachSession(sessionId: string, opts?: { focus?: boolean }): Promise<{ id: string }>;
    /** Oeffnet ein SFTP-Fenster (Dateimanager) fuer den Host. */
    openSftp(hostId: string): Promise<{ id: string }>;
    /** Schliesst ein zuvor geoeffnetes Fenster (Panel, Terminal oder SFTP). */
    closeWindow(id: string): Promise<void>;
  };
}

/** Ein geladenes, aktives Plugin. */
export interface LoadedPlugin {
  name: string;
  version: string;
  description?: string;
  dir: string;
  enabled: boolean;
  tabs: PluginTabDef[];
  hasUi: boolean;
  uiEntry?: string;
  /** GitHub-Repo aus dem Manifest (gilt nur ohne gepinnte Quelle). */
  manifestRepo: string | null;
  /** Vom Manifest angeforderte Berechtigungen (KEINE Zustimmung, nur Information). */
  requestedPermissions: PluginPermission[];
  /** true, wenn der Benutzer das Plugin fuer genau diese Berechtigungs-Menge freigegeben hat. */
  approved: boolean;
  /** Beim Deaktivieren/Entfernen aufzurufende dispose-Funktion. */
  dispose?: () => void;
  /** `revoked`: beim Laden gescheitert, auch bereits eingereihte Storage-Zugriffe verfallen. */
  state: 'active' | 'unloaded' | 'revoked';
  /** Stand beim Laden; nach einem Austausch ist er veraltet und der Datenzugriff gesperrt. */
  dataEpoch: number;
  session: Map<string, unknown>;
}
