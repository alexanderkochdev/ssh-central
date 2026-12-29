import type { IpcChannels } from './channels.js';
import type {
  GenerateSshKeyRequest,
  ImportSshKeyRequest,
  SshKeyCopyPrivateRequest,
  SshKeyResult,
  SshKeyUpdateRequest,
  VaultChangeMasterPasswordRequest,
  VaultCreateOptions,
  VaultEntryCreateRequest,
  VaultEntryDeleteRequest,
  VaultEntryGetRequest,
  VaultEntrySummary,
  VaultEntryUpdateRequest,
  VaultInfo,
  VaultMeta,
  VaultUnlockRequest,
} from './vault.js';
import type { Host, HostDeleteRequest, HostUpsertRequest } from './hosts.js';
import type {
  AttachRequest,
  CommandRunRequest,
  CommandRunResult,
  ConnectRequest,
  DisconnectRequest,
  ResizeRequest,
  SessionInfo,
  SshEvent,
  WriteRequest,
} from './ssh.js';
import type {
  CancelTransferRequest,
  FsListRequest,
  FsListResponse,
  SftpBatchTotalRequest,
  SftpEvent,
  SftpOpenResult,
  TransferInfo,
  TransferRequest,
} from './sftp.js';
import type { ListLocalRequest, ListLocalResponse, LocalFileEntry, MkdirLocalRequest, OpenerInfo } from './fs.js';
import type {
  PluginApprovalRequest,
  PluginDialogRequest,
  PluginInstallDialogLabels,
  PluginIpcInvokeRequest,
  PluginIpcInvokeResponse,
  PluginIpcPush,
  PluginInfo,
  PluginInstallPreview,
  PluginLogEntry,
  PluginPermission,
  PluginPermissionRequest,
  PluginPrepareRequest,
  PluginRemoteResult,
  PluginSetEnabledRequest,
  PluginSetOptionsRequest,
  PluginTabData,
  PluginTabRequest,
  PluginTokenStatus,
  PluginUpdateStatus,
} from './plugins.js';
import type { UserSettingsValues, VaultSettingsPatch, VaultSettingsValues } from './setting-definitions.js';
import type { SystemStats } from './system.js';
import type { AutoUpdateState, UpdateCheckResult } from './update.js';

export type SettingsScope = 'user' | 'vault';

export interface SettingsChangedPayload {
  scope: SettingsScope;
  values: UserSettingsValues | VaultSettingsValues;
}

/** Ergebnis von `settings:get`: beide Provider-Staende in einem Aufruf. */
export interface SettingsGetResult {
  user: UserSettingsValues;
  vault: VaultSettingsValues;
}

/**
 * Die vollstaendige, typisierte API, die der Preload via contextBridge als `window.api`
 * exponiert. Der Renderer darf NUR diese Methoden verwenden - kein direkter Zugriff
 * auf fs/net/child_process.
 */
export interface SshCentralApi {
  vault: {
    status(): Promise<VaultInfo>;
    list(): Promise<VaultMeta[]>;
    switch(name: string): Promise<VaultInfo>;
    create(options: VaultCreateOptions): Promise<void>;
    unlock(request: VaultUnlockRequest): Promise<void>;
    lock(): Promise<void>;
    changeMasterPassword(request: VaultChangeMasterPasswordRequest): Promise<void>;
    entries: {
      list(): Promise<VaultEntrySummary[]>;
      create(request: VaultEntryCreateRequest): Promise<string>;
      update(request: VaultEntryUpdateRequest): Promise<void>;
      remove(request: VaultEntryDeleteRequest): Promise<void>;
      /** Holt das Passwort eines Eintrags fuer einen expliziten Copy-Vorgang (Clipboard-Guard). */
      get(request: VaultEntryGetRequest): Promise<string | undefined>;
    };
    keys: {
      generate(request: GenerateSshKeyRequest): Promise<SshKeyResult>;
      import(request: ImportSshKeyRequest): Promise<SshKeyResult>;
      /** Editieren eines Key-Eintrags (Name, Notizen, Passphrase, privater Key). */
      update(request: SshKeyUpdateRequest): Promise<SshKeyResult>;
      /** Kopiert den privaten Key im Main-Process inklusive Clipboard-Guard (nie an den Renderer). */
      copyPrivate(request: SshKeyCopyPrivateRequest): Promise<void>;
    };
  };
  hosts: {
    list(): Promise<Host[]>;
    upsert(request: HostUpsertRequest): Promise<Host>;
    remove(request: HostDeleteRequest): Promise<void>;
  };
  ssh: {
    connect(request: ConnectRequest): Promise<{ sessionId: string }>;
    /**
     * Uebernimmt die bisherige Ausgabe einer Session (kommt als `sessionReplay` ueber `ssh:event`).
     * false, wenn die Session bereits beendet ist.
     */
    attach(request: AttachRequest): Promise<boolean>;
    disconnect(request: DisconnectRequest): Promise<void>;
    resize(request: ResizeRequest): Promise<void>;
    write(request: WriteRequest): Promise<void>;
    listSessions(): Promise<SessionInfo[]>;
    /** Fuehrt ein einzelnes Kommando auf einem Host aus und liefert Output + Exit-Code. */
    exec(request: CommandRunRequest): Promise<CommandRunResult>;
  };
  sftp: {
    /** Oeffnet eine SFTP-Session und liefert Startverzeichnis-Kontext fuer die Initial-Navigation. */
    open(request: { hostId: string }): Promise<SftpOpenResult>;
    close(request: { handle: string }): Promise<void>;
    openRemote(request: { handle: string; remotePath: string; openerId: string }): Promise<void>;
    createFile(request: { handle: string; path: string }): Promise<void>;
    list(request: FsListRequest): Promise<FsListResponse>;
    mkdir(request: FsListRequest): Promise<void>;
    rename(handle: string, oldPath: string, newPath: string): Promise<void>;
    remove(handle: string, path: string, isDirectory: boolean): Promise<void>;
    upload(request: TransferRequest): Promise<TransferInfo>;
    download(request: TransferRequest): Promise<TransferInfo>;
    cancel(request: CancelTransferRequest): Promise<void>;
    /** Meldet vorab, wie viele Dateien im kommenden Batch hoch-/heruntergeladen werden. */
    setBatchTotal(request: SftpBatchTotalRequest): Promise<void>;
  };
  fs: {
    home(): Promise<string>;
    listDrives(): Promise<LocalFileEntry[]>;
    listLocal(request: ListLocalRequest): Promise<ListLocalResponse>;
    mkdirLocal(request: MkdirLocalRequest): Promise<void>;
    deleteLocal(request: { path: string; isDirectory: boolean }): Promise<void>;
    renameLocal(request: { oldPath: string; newPath: string }): Promise<void>;
    openPath(path: string): Promise<void>;
    listOpeners(): Promise<OpenerInfo[]>;
    openWith(request: { path: string; openerId: string }): Promise<void>;
    createFileLocal(path: string): Promise<void>;
    openInVscode(request: { folder?: string; remote?: { user?: string; host: string; path: string } }): Promise<void>;
    /**
     * Absoluter Pfad einer aus dem Betriebssystem (Explorer/Finder) per Drag&Drop
     * uebergebenen Datei. Electron entfernt `File.path` ab v32; der Preload loest den
     * Pfad ueber `webUtils.getPathForFile` auf. Synchron, da im Drop-Handler benoetigt.
     */
    pathForFile(file: File): string;
  };
  /**
   * Schema-getriebene Einstellungen. Zwei getrennte Provider:
   * - 'user'  -> geräteweit in %APPDATA%/@ssh-local (vor dem Unlock verfügbar)
   * - 'vault' -> pro Vault in der .kdbx (portabel)
   * Beide validieren ueber die gemeinsamen SettingDefinitionen (ipc-contracts).
   */
  settings: {
    getUser(): Promise<UserSettingsValues>;
    getVault(): Promise<VaultSettingsValues>;
    setUser(patch: Partial<UserSettingsValues>): Promise<UserSettingsValues>;
    setVault(patch: VaultSettingsPatch): Promise<VaultSettingsValues>;
    /** Wird nach jeder Aenderung an alle Fenster gepusht (Main -> Renderer). */
    onChanged(handler: (payload: SettingsChangedPayload) => void): () => void;
    // Bestehende Main-wirksame Kanäle (bis der Renderer vollständig migriert ist).
    setAutoLock(minutes: number): void;
    setSftpConcurrency(concurrency: number): void;
  };
  /** Native Ordner-/Datei-Dialoge (fuer SettingDefinition type 'folder'/'file'). */
  dialog: {
    pickFolder(): Promise<string | null>;
    pickFile(): Promise<string | null>;
    /**
     * Speicherziel fuer einen einzelnen Download waehlen ("Herunterladen zu ..."). Liefert
     * den vollen Zielpfad oder null bei Abbruch.
     */
    saveFile(request: { suggestedName?: string }): Promise<string | null>;
  };
  /** App-Informationen aus dem Main-Process (nicht aus dem Renderer-Build). */
  app: {
    /** Installierte App-Version (`app.getVersion()` im Main-Process). */
    getVersion(): Promise<string>;
  };
  /** System-Ressourcen-Statistiken (CPU, RAM, GPU, Speicher) fuer die Statusleiste. */
  system: {
    getStats(): Promise<SystemStats>;
  };
  /**
   * Zwischenablage via Electron-Main (zuverlaessig, unabhaengig vom Renderer-Fokus).
   * Wird vom Clipboard-Guard genutzt, um kopierte Vault-Passwoerter nach kurzer Zeit
   * zuverlaessig wieder zu entfernen.
   */
  clipboard: {
    write(text: string): Promise<void>;
    read(): Promise<string>;
  };
  /**
   * Update-Fluss. `check` fragt die GitHub-Releases ab (nicht-blockierend beim App-Start).
   * Kann der Build sich selbst aktualisieren (`canAutoUpdate`), laedt `download` das Paket
   * ueber electron-updater herunter und `install` startet die App neu in die neue Version.
   * Sonst bleibt `open` (Release-Seite im Browser) als manueller Weg.
   */
  update: {
    check(): Promise<UpdateCheckResult>;
    /** Einmaliger Check im aktuell gespeicherten Kanal (z.B. nach Kanalwechsel). */
    checkNow(): Promise<UpdateCheckResult>;
    /** Oeffnet die Release-Seite im Standard-Browser. */
    open(url: string): void;
    /** Startet den In-App-Download; Fortschritt kommt ueber `onState`. */
    download(): Promise<AutoUpdateState>;
    /** Beendet die App und installiert das heruntergeladene Update. */
    install(): void;
    /** Abo auf den Update-Fortschritt (Main -> Renderer). Gibt die Abmelde-Funktion zurueck. */
    onState(handler: (state: AutoUpdateState) => void): () => void;
  };
  /**
   * Oeffnet neue, unabhaengige Fenster fuer Terminal-/SFTP-Sessions (unbegrenzt parallel).
   * Jedes Fenster verbindet sich selbst ueber die Host-ID.
   */
  windows: {
    openTerminal(hostId: string): void;
    openSftp(hostId: string): void;
    /** Setzt den OS-Fenstertitel (z.B. fuer benannte Sessions im Terminal-Fenster). */
    setTitle(title: string): void;
    /**
     * Meldet eine selbst-erzeugte SSH-Session an das aktuelle Fenster. Der Main-Process
     * trennt die Session zuverlaessig, sobald dieses Fenster geschlossen wird (React-Unmount
     * laeuft in Electron beim Fensterschliessen nicht zuverlaessig).
     */
    attachSession(sessionId: string): void;
    /**
     * Meldet einen selbst-geoeffneten SFTP-Handle an das aktuelle Fenster. Der Main-Process
     * schliesst die SFTP-Session zuverlaessig, sobald dieses Fenster geschlossen wird.
     */
    attachSftp(handle: string): void;
  };
  /**
   * Plugin-Verwaltung: lokal installierte Plugins (aus ZIP) auflisten, installieren,
   * deinstallieren, aktivieren/deaktivieren. `install()` oeffnet einen nativen Datei-Dialog.
   * `getTab` liefert Tab-Inhalt (Text oder UI-Seiten-URL). `invoke`/`onIpc` bilden die
   * Bidirektionale Bridge zwischen Plugin-UI (iframe) und Plugin-Modul im Main-Process.
   * `dialog` zeigt angefragte native Dialoge, `permissionsList`/`grant`/`revoke` verwalten
   * die Faehigkeiten eines Plugins.
   */
  plugins: {
    list(): Promise<PluginInfo[]>;
    install(labels: PluginInstallDialogLabels): Promise<PluginInfo[]>;
    uninstall(name: string): Promise<PluginInfo[]>;
    setEnabled(request: PluginSetEnabledRequest): Promise<PluginInfo[]>;
    getTab(request: PluginTabRequest): Promise<PluginTabData>;
    invoke(request: PluginIpcInvokeRequest): Promise<PluginIpcInvokeResponse>;
    onIpc(handler: (push: PluginIpcPush) => void): () => void;
    dialog(request: PluginDialogRequest): Promise<unknown>;
    dialogResponse(requestId: string, value: string | boolean | null): void;
    setTabFocus(request: { plugin: string; tabId: string; type: 'opened' | 'closed' | 'focused' | 'blurred' }): void;
    permissionsList(): Promise<Record<string, PluginPermission[]>>;
    grantPermission(request: PluginPermissionRequest): Promise<void>;
    revokePermission(request: PluginPermissionRequest): Promise<void>;
    /** Optionen eines Plugins schreiben (z.B. Berechtigungen automatisch erlauben). */
    setOptions(request: PluginSetOptionsRequest): Promise<PluginInfo[]>;
    /**
     * Gibt ein Plugin frei (Zustimmung fuer die aktuell angeforderten Berechtigungen).
     * Erst danach wird der Plugin-Code geladen und ausgefuehrt.
     */
    approve(request: PluginApprovalRequest): Promise<PluginInfo[]>;
    /** Verweigert die Freigabe dauerhaft (widerruft zusaetzlich alle erteilten Rechte). */
    deny(request: PluginApprovalRequest): Promise<PluginInfo[]>;
    storageClear(plugin: string): Promise<void>;
    /** Plugin-Logs abrufen (optional gefiltert nach Plugin-ID). */
    getLogs(plugin?: string): Promise<PluginLogEntry[]>;
    /** Laedt und prueft ein Paket von GitHub, ohne es zu installieren oder auszufuehren. */
    prepareRemote(request: PluginPrepareRequest): Promise<PluginRemoteResult<PluginInstallPreview>>;
    /** Installiert das vorbereitete Paket (bei Neuinstallation inkl. Freigabe und Aktivierung). */
    commitRemote(ticket: string): Promise<PluginRemoteResult<PluginInfo[]>>;
    /** Verwirft ein vorbereitetes Paket; unbekannte Tickets werden ignoriert. */
    cancelRemote(ticket: string): Promise<void>;
    /** Prueft alle installierten Plugins; Fehler stehen je Plugin in `error`. */
    checkUpdates(): Promise<PluginUpdateStatus[]>;
    tokenStatus(): Promise<PluginTokenStatus>;
    /** Speichert den GitHub-Token verschluesselt (ohne ihn bei GitHub zu pruefen). */
    setToken(token: string): Promise<PluginRemoteResult<PluginTokenStatus>>;
    clearToken(): Promise<PluginTokenStatus>;
  };
  /**
   * Ereignis-Abo. Fuer Terminal-/SFTP-Stroeme wird stattdessen ein MessageChannel
   * ueber `stream:setup` verwendet (siehe Desktop-Implementierung).
   */
  onEvent(channel: (typeof IpcChannels)[keyof typeof IpcChannels], handler: (payload: unknown) => void): () => void;
}

export type { VaultInfo, Host, SessionInfo, SftpEvent, SshEvent, TransferInfo, LocalFileEntry };
