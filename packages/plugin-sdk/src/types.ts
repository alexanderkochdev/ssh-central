// Das SDK ist selbststaendig (keine Abhaengigkeit auf weitere @ssh-central/*-Pakete),
// damit es ausserhalb des Monorepos per file:/git-Referenz installierbar ist.

/** Permission / Faehigkeit eines Plugins. */
export type PluginPermission = 'hosts' | 'exec' | 'terminal' | 'sftp' | 'windows' | 'settings';

/** Geräteweite UserSettings (read-only für Plugins). */
export interface UserSettingsValues {
  language: string;
  theme: 'dark' | 'light';
  terminalFontSize: number;
  showDebugLog: boolean;
  /** Ziel (Host/IP), das für die Latenz-Anzeige regelmäßig angepingt wird. */
  pingTarget: string;
  /** Hardware-Infoleiste (CPU/RAM/GPU/Disk/Netzwerk) unten im Hauptfenster anzeigen. */
  showSystemBar: boolean;
}

/** Pro-Vault Settings (read-only fuer Plugins). */
export interface VaultSettingsValues {
  autoLockMinutes: number;
  sftpConcurrency: number;
  defaultOpener: string;
  /** Sekunden, nach denen ein kopiertes Passwort aus der Zwischenablage entfernt wird (0 = nie). */
  clipboardClearSeconds: number;
  fileOpeners: Record<string, string>;
}

/** SFTP-Startmodus eines Hosts (Initialverzeichnis beim Verbinden). */
export type SftpStartMode = 'ask' | 'home' | 'last';

/** Ein SFTP-Lesezeichen: schneller Einstieg an einen oft genutzten Ort. */
export interface SftpBookmark {
  slug: string;
  label: string;
  description: string;
  path: string;
}

/** Host-Metadaten (nur Referenzen auf Vault-Secrets, nie Klartext). */
export interface Host {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: 'password' | 'key';
  secrets: {
    passwordRef?: string;
    keyRef?: string;
    keyPassphraseRef?: string;
  };
  tags: string[];
  fingerprint?: string;
  notes?: string;
  sftpBookmarks?: SftpBookmark[];
  lastSftpDir?: string;
  sftpStartMode?: SftpStartMode;
  createdAt: number;
  updatedAt: number;
}

/** Ein Eintrag eines Remote-Verzeichnisses (Ergebnis von `api.sftp.list` / `api.sftp.stat`). */
export interface SftpEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size?: number;
  mode?: number;
  modifiedAt?: number;
}

/** Kodierung fuer `api.sftp.readFile` / `api.sftp.writeFile`. */
export type SftpFileEncoding = 'utf8' | 'base64';

/** Ergebnis von `api.ssh.exec` (nur Output + Exit-Code, keine Secrets). */
export interface CommandResult {
  hostId: string;
  success: boolean;
  exitCode?: number;
  output: string;
  error?: string;
  /** true, wenn die Ausgabe das Limit (~256 KiB) ueberschritt und gekappt wurde. */
  truncated?: boolean;
}

/** Ergebnis von `api.ssh.run` in einer persistenten Shell-Session. */
export interface ShellCommandResult {
  success: boolean;
  exitCode?: number;
  output: string;
  error?: string;
  /** true, wenn die Ausgabe das Limit (~256 KiB) ueberschritt und gekappt wurde. */
  truncated?: boolean;
}

/** Terminal-Session-Metadaten (in `ssh:event/sessionCreated`). */
export interface SessionInfo {
  id: string;
  hostId: string;
  status: 'connecting' | 'connected' | 'closing' | 'closed' | 'error';
  title: string;
  error?: string;
  startedAt: number;
}

/** Transfer-Fortschritt eines SFTP-Uploads/Downloads (in `sftp:event`). */
export interface TransferInfo {
  id: string;
  direction: 'upload' | 'download';
  localPath: string;
  remotePath: string;
  totalBytes: number;
  transferredBytes: number;
  status: 'queued' | 'running' | 'paused' | 'done' | 'canceled' | 'error';
  error?: string;
}

export type SshEvent =
  | { type: 'sessionCreated'; session: SessionInfo }
  | { type: 'sessionStatus'; sessionId: string; status: SessionInfo['status']; error?: string }
  | { type: 'sessionData'; sessionId: string; data: string }
  | { type: 'sessionClosed'; sessionId: string };

export type SftpEvent =
  | { type: 'transferQueued'; transfer: TransferInfo }
  | { type: 'transferProgress'; transfer: TransferInfo }
  | { type: 'transferDone'; transfer: TransferInfo }
  | { type: 'transferError'; transfer: TransferInfo }
  | { type: 'transferBatchTotal'; total: number; totalBytes: number }
  | { type: 'directoryChanged'; handle: string; path: string }
  /** Eine extern bearbeitete Datei kam nicht auf dem Server an; ohne `error` endete die Verbindung vorher. */
  | { type: 'remoteEditFailed'; remotePath: string; localPath: string; error?: string }
  | { type: 'connectionClosed'; hostId: string };

export type VaultEvent = { type: 'unlocked' } | { type: 'locked' } | { type: 'autoLocked'; reason: string };

/** Bekannte Main-Events fuer die typisierte `events.on(channel, listener)`-Variante. */
export interface PluginEventMap {
  'ssh:event': SshEvent;
  'sftp:event': SftpEvent;
  'vault:event': VaultEvent;
}

export type PluginEventChannel = keyof PluginEventMap;

/** Inhalt eines Tabs (Text oder UI-Seiten-URL). */
export interface PluginTabData {
  title: string;
  body?: string;
  /** Falls gesetzt: laedt die Plugin-UI-Seite (plugin://) statt Klartext. */
  url?: string;
  /** Initiale Daten fuer die UI-Seite. */
  data?: unknown;
}

/** Verbindungskonfiguration, die ein Plugin in `resolveConnectionConfig` liefern darf. */
export interface HostConnectionConfig {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  readyTimeout?: number;
  keepaliveInterval?: number;
  expectedFingerprint?: string;
}

/** Tab, den ein Plugin zu Hosts/Vault hinzufuegen kann. */
export interface PluginTabDef {
  id: string;
  label: string;
}

export type ConnectionConfigMiddleware = (
  host: Host,
  next: () => Promise<HostConnectionConfig>,
) => Promise<HostConnectionConfig>;

export type PluginEventListener = (channel: string, payload: unknown) => void;

export type TabDataProvider = (tabId: string, ctx?: { url?: string }) => Promise<PluginTabData>;

export type TabFocusListener = (event: { type: 'opened' | 'closed' | 'focused' | 'blurred'; tabId: string }) => void;

export interface IpcSenderInfo {
  tabId?: string;
  windowId?: string;
}

export type IpcHandler<TReq = unknown, TRes = unknown> = (req: TReq, sender: IpcSenderInfo) => Promise<TRes>;

export type IpcListener = (req: unknown, sender: IpcSenderInfo) => void;

/** Vollstaendige Plugin-API, die ein Plugin in `register(api)` erhaelt. */
export interface PluginApi {
  meta: {
    id(): string;
  };
  log: {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
  };
  hooks: {
    resolveConnectionConfig(handler: ConnectionConfigMiddleware): void;
  };
  events: {
    /** Auf alle Main-Events reagieren (channel + payload). */
    on(listener: PluginEventListener): void;
    /** Nur auf einen bestimmten Channel reagieren (typisierter Payload). */
    on<C extends PluginEventChannel>(channel: C, listener: (payload: PluginEventMap[C]) => void): void;
  };
  tabs: {
    register(tab: PluginTabDef, provider: TabDataProvider): void;
    onFocus(listener: TabFocusListener): void;
  };
  ipc: {
    handle<TReq = unknown, TRes = unknown>(channel: string, handler: IpcHandler<TReq, TRes>): void;
    on(channel: string, handler: IpcListener): void;
    send<T = unknown>(channel: string, payload: T): void;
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
    set(key: string, value: string): Promise<void>;
    get(key: string): Promise<string | undefined>;
    delete(key: string): Promise<void>;
    list(): Promise<string[]>;
  };
  storage: {
    get(key: string): Promise<string | undefined>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
    dir(): Promise<string>;
    clear(): Promise<void>;
  };
  session: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
    delete(key: string): void;
  };
  permissions: {
    list(): Promise<PluginPermission[]>;
    onChanged(listener: (perms: PluginPermission[]) => void): void;
  };
  services: {
    hosts: {
      /** Host-Metadaten lesen (Permission 'hosts', nie Klartext-Secrets). Bei gesperrtem Tresor leer. */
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
     * Fuehrt ein nicht-interaktives Kommando auf einem Host aus und liefert Output + Exit-Code.
     * Permission 'exec'. Teilt die Verbindung (Multiplexing) mit bestehenden Sessions.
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
    ): Promise<CommandResult>;
    /** Listet die aktuell offenen SSH-Sessions (Permission 'terminal'). */
    listSessions(): Promise<SessionInfo[]>;
    /**
     * Oeffnet eine persistente Shell-Session (Permission 'terminal'): Shell-Zustand
     * (`cd`, exportierte Variablen, Aliasse) bleibt ueber `run()`-Aufrufe erhalten.
     */
    openSession(hostId: string): Promise<{ sessionId: string }>;
    /**
     * Fuehrt ein Kommando in einer persistenten Shell-Session aus (Permission 'terminal').
     * Aufrufe auf derselben Session laufen nacheinander; Timeout Default 30 s, Max 10 min.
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
    /** Oeffnet ein eigenes Terminal-Fenster fuer den Host. Erzeugt eine geteilte
     *  Session (keine Duplikat-Verbindung); `sessionId` kann via `api.terminal.*`
     *  zur Steuerung derselben Session verwendet werden. */
    openTerminal(hostId: string, opts?: { command?: string }): Promise<{ id: string; sessionId: string }>;
    /**
     * Zeigt eine Session aus `api.ssh.openSession` in einem Terminal-Fenster (Permissions 'terminal' + 'windows').
     * Ein bereits offenes Fenster wird wiederverwendet. Eingaben erreichen nur laufende Kommandos (z. B. ein
     * sudo-Passwort). Schliesst der Nutzer das Fenster, endet die Session. `focus` (Default true) holt es nach vorn.
     */
    attachSession(sessionId: string, opts?: { focus?: boolean }): Promise<{ id: string }>;
    /** Oeffnet ein eigenes SFTP-Fenster (Dateimanager) fuer den Host. */
    openSftp(hostId: string): Promise<{ id: string }>;
    /** Schliesst ein zuvor geoeffnetes Fenster (Panel, Terminal oder SFTP). */
    closeWindow(id: string): Promise<void>;
  };
}

/** Ein Plugin-Modul (CommonJS: module.exports = { register, dispose? }). */
export interface PluginModule {
  register(api: PluginApi): void;
  dispose?(api: PluginApi): void;
}

/** Manifest eines Plugins (package.json im Plugin-Ordner). */
export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  main?: string;
  sshCentral?: {
    enabled?: boolean;
    tabs?: PluginTabDef[];
    ui?: { entry: string };
    permissions?: Partial<Record<PluginPermission, boolean>>;
  };
}
