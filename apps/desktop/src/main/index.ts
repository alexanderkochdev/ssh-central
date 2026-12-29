import { app, dialog, ipcMain, BrowserWindow, clipboard, net, shell } from 'electron';
import log from 'electron-log/main';
import { autoUpdater } from 'electron-updater';
import { basename, join } from 'node:path';
import {
  IpcChannels,
  USER_SETTINGS_DEFAULTS,
  VAULT_SETTINGS_DEFAULTS,
  type SettingsChangedPayload,
  type SettingsScope,
  type UpdateChannel,
  type UserSettingsValues,
  type VaultSettingsPatch,
  type VaultSettingsValues,
  withErrorCode,
} from '@ssh-central/ipc-contracts';
import { pendingVaultAccess } from '@ssh-central/vault';
import { VaultService } from './services/vault-service.js';
import { HostStore } from './services/host-store.js';
import { UserSettings } from './services/user-settings.js';
import { VaultSettings } from './services/vault-settings.js';
import { KdbxVaultSettingsStorage } from './services/kdbx-vault-settings-storage.js';
import { SshService } from './services/ssh-service.js';
import { SftpService } from './services/sftp-service.js';
import { AutoLock } from './services/auto-lock.js';
import { ReleaseChecker } from './services/release-checker.js';
import {
  AutoUpdateService,
  detectAutoUpdateEnvironment,
  isAutoUpdateSupported,
  type UpdaterPort,
} from './services/auto-updater.js';
import { defaultUpdateChannel, isDevelopBuild, resolveUpdateChannel } from './services/update-channel.js';
import { resolveConnectionConfig } from './services/credential-resolver.js';
import { collectSystemStats, setPingTarget } from './services/system-stats.js';
import { registerIpc } from './ipc/router.js';
import type { AppServices } from './ipc/types.js';
import { createMainWindow } from './windows.js';
import { registerAppProtocol, registerSchemePrivileges } from './protocol.js';
import { SessionWindowManager } from './session-windows.js';
import { PluginManager, type PluginServices } from './plugin/plugin-manager.js';
import { registerPluginProtocol } from './plugin/plugin-protocol.js';
import { createPluginDialogBroker } from './ipc/plugins.ipc.js';
import { registerPluginRemoteIpc } from './ipc/plugin-remote.ipc.js';
import { electronHttp } from './plugin/electron-http.js';
import { GitHubReleaseClient } from './plugin/github-releases.js';
import { GitHubTokenStore } from './plugin/github-token-store.js';
import { PluginUpdateChecker } from './plugin/plugin-update-checker.js';
import { RemotePluginInstaller } from './plugin/remote-installer.js';
import { electronSafeStorage } from './services/safe-storage.js';
import { withCauseLogging } from './services/error-causes.js';

// MUSS vor app.whenReady() erfolgen (privilegierte Schema-Registrierung).
registerSchemePrivileges();
log.initialize();

// Unbehandelte Fehler im Main-Process festhalten (elektron-log).
process.on('uncaughtException', (err) => {
  log.error('[main] uncaughtException:', err);
});
process.on('unhandledRejection', (reason) => {
  log.error('[main] unhandledRejection:', reason);
});
const services = {} as AppServices;
let mainWindow: BrowserWindow | null = null;
let sessionWindows: SessionWindowManager | null = null;
let plugins: PluginManager | null = null;

// GitHub-Update-Check beim App-Start (nicht-blockierend). Fetch via Electron net.fetch.
const releaseChecker = new ReleaseChecker((url) =>
  net.fetch(url, { headers: { 'User-Agent': 'ssh-central-update-check' } }),
);

// In-App-Update (electron-updater). Der Cast auf den schlanken UpdaterPort haelt den Service
// frei von electron-updater-Typen und damit ohne Electron-Harness testbar.
autoUpdater.logger = log;
const autoUpdates = new AutoUpdateService(
  autoUpdater as unknown as UpdaterPort,
  (state) => emit(IpcChannels.updateState, state),
  isAutoUpdateSupported(detectAutoUpdateEnvironment(app.isPackaged)),
  defaultUpdateChannel(app.getVersion()),
  isDevelopBuild(app.getVersion()),
);

// Schema-getriebene Settings (ipc-contracts).
// - UserSettings: geräteweit in %APPDATA%/@ssh-local (vor dem Unlock verfügbar)
// - VaultSettings: pro Vault in der .kdbx (portabel) - KDBX-Persistenz in Phase 2,
//   bis dahin als In-Memory-Stub, damit die Architektur bereits voll verdrahtet ist.
let userSettings: UserSettings | null = null;
let vaultSettings: VaultSettings | null = null;

/** Pusht eine Settings-Änderung an alle Fenster (user UND vault). */
function emitSettings(scope: SettingsScope, values: UserSettingsValues | VaultSettingsValues): void {
  emit(IpcChannels.settingsChanged, {
    scope,
    values,
  } satisfies SettingsChangedPayload);
}

/** Wendet Vault-Settings an, die im Main wirken (Auto-Lock). */
function applyVaultSettings(values: VaultSettingsValues): void {
  autoLock.setMinutes(values.autoLockMinutes);
}

/** Synchronisiert den Update-Kanal mit Updater und Release-Checker. */
function applyUpdateChannel(channel: UpdateChannel): void {
  autoUpdates.setChannel(channel);
  releaseChecker.setChannel(channel);
}

/** Wendet User-Settings an, die im Main wirken (SFTP-Parallelitaet, Bandbreiten-Limits, Update-Kanal). */
function applyUserSettings(values: UserSettingsValues): void {
  services.sftp?.setConcurrency(Math.max(1, Math.min(16, values.sftpConcurrency)));
  services.sftp?.setBandwidth(Math.max(0, values.maxUploadSpeed), Math.max(0, values.maxDownloadSpeed));
  applyUpdateChannel(values.updateChannel);
}

/** Laedt die VaultSettings aus der gerade entsperrten .kdbx, wendet Wirkungen an und meldet den Stand an die UI. */
async function reloadVaultSettings(): Promise<void> {
  if (!vaultSettings) {
    return;
  }
  await vaultSettings.load();
  applyVaultSettings(vaultSettings.get());
  emitSettings('vault', vaultSettings.get());
}

// ------------------------------------------------------------------ Auto-Lock
const autoLock = new AutoLock({
  isUnlocked: () => services.vault?.underlying?.state === 'unlocked',
  isBusy: () => services.sftp?.hasActiveTransfers() ?? false,
  lock: () => {
    log.info('[main] auto-lock nach Inaktivität');
    void services.ssh?.dispose();
    void services.sftp?.dispose();
    services.vault?.lock();
    emit(IpcChannels.vaultEvent, {
      type: 'autoLocked',
      reason: 'Inaktivitaet',
    });
  },
});

// Aktivitaet = echte Eingaben in jedem App-Fenster. IPC zaehlt nicht: die Statusleiste pollt.
app.on('browser-window-created', (_event, win) => {
  const onActivity = (): void => autoLock.activity();
  win.webContents.on('input-event', onActivity);
  // Eingaben in Plugin-Tabs (iframe) meldet `input-event` nicht, diese beiden schon.
  win.webContents.on('before-input-event', onActivity);
  win.webContents.on('before-mouse-event', onActivity);
});

/** Sendet ein Ereignis an das Hauptfenster, Session-Fenster UND alle Plugin-Listener. */
function emit(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  sessionWindows?.broadcast(channel, payload);
  plugins?.emit(channel, payload);
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  log.info('[main] app ready');

  // Renderer für Produktion über app:// servieren (ES-Module, kein file://-Problem).
  registerAppProtocol(join(__dirname, '../renderer'));
  log.info('[main] app protocol registered');

  const vault = new VaultService();
  // Hosts liegen im aktiven Tresor; hosts.json ist nur noch die Quelle der Uebernahme.
  const hosts = new HostStore({
    legacyPath: join(userData, 'hosts.json'),
    localStatePath: join(userData, 'host-local-state.json'),
    activeVault: () => vault.underlying,
    countVaults: async () => (await vault.listVaults()).filter((meta) => meta.exists).length,
    log,
  });
  await hosts.load();

  // Settings-Provider (Schema-getrieben, ipc-contracts).
  const appDataBase = app.getPath('appData'); // %APPDATA% (Roaming)
  userSettings = new UserSettings(join(appDataBase, '@ssh-local'), app.getVersion());
  await userSettings.load();
  // Latenz-Messung: Ping-Ziel aus den UserSettings übernehmen.
  setPingTarget(userSettings.get().pingTarget);

  // VaultSettings liegen IN der .kdbx (dedizierter "SSH Central/Settings"-Eintrag).
  // Hinweis: Bei gelocktem/fehlendem Vault bleiben die In-Memory-Defaults aktiv; nach dem
  // Unlock werden die Vault-Settings über den Unlock-Flow neu geladen (siehe router).
  vaultSettings = new VaultSettings(new KdbxVaultSettingsStorage(() => vault.underlying));
  await vaultSettings.load();

  // Plugin-Protocol registrieren (serviert plugin://-UI-Dateien).
  registerPluginProtocol(join(userData, 'plugins'));

  // Löst Verbindungsparameter aus Host-Metadaten + Vault auf (nur Main-Process),
  // durchläuft dabei die Plugin-Middleware-Kette (Erweitern/Überschreiben).
  const getConfig = async (hostId: string) => {
    if (!vault.underlying.isUnlocked) {
      throw new Error(withErrorCode('Der Tresor ist gesperrt. Bitte zuerst entsperren.', 'vault.locked'));
    }
    const host = hosts.getById(hostId);
    if (!host) {
      throw new Error(withErrorCode('Host nicht gefunden.', 'host.missing'));
    }
    return plugins!.resolveConnectionConfig(host, () =>
      Promise.resolve(resolveConnectionConfig(host, vault.underlying)),
    );
  };

  // TOFU: Host-Key-Fingerprint nach dem ersten erfolgreichen Connect am Host speichern.
  // Laesst sich der Tresor gerade nicht speichern, bleibt die Verbindung trotzdem nutzbar.
  const persistFingerprint = (hostId: string, fingerprint: string): Promise<void> =>
    hosts
      .setFingerprint(hostId, fingerprint)
      .catch((err: Error) => log.error('[main] Host-Key-Fingerprint nicht gespeichert:', err.message));

  services.vault = vault;
  services.hosts = hosts;
  services.ssh = new SshService(
    getConfig,
    (event) => {
      emit(IpcChannels.sshEvent, event);
      // Session beendet (Remote-Close, Vault-Lock, disconnect): zugehöriges Terminal-Fenster
      // automatisch schließen (die Meldung im Hauptfenster liefert bereits das sessionClosed-Event).
      if (event.type === 'sessionClosed') {
        sessionWindows?.closeTerminalSession(event.sessionId);
      }
    },
    persistFingerprint,
  );
  // Plugin-Uploads/-Downloads: das bei `sftp.open` erzeugte Handle erst schliessen, wenn der
  // Transfer beendet ist (done/error/canceled) - sonst bleiben pro Plugin-Transfer Handles offen.
  const pluginTransferHandles = new Map<string, string>();
  services.sftp = new SftpService(
    getConfig,
    (event) => {
      if (event.type === 'transferProgress') {
        const status = event.transfer.status;
        if (status === 'done' || status === 'error' || status === 'canceled') {
          const handle = pluginTransferHandles.get(event.transfer.id);
          if (handle) {
            pluginTransferHandles.delete(event.transfer.id);
            services.sftp.close(handle);
          }
        }
      }
      emit(IpcChannels.sftpEvent, event);
      // SFTP-Verbindung unerwartet beendet: die zugehörigen SFTP-Fenster automatisch schließen.
      if (event.type === 'connectionClosed') {
        sessionWindows?.closeSftpHost(event.hostId);
      }
    },
    persistFingerprint,
    (hostId, dir) =>
      hosts
        .persistLastSftpDir(hostId, dir)
        .catch((err: Error) => log.warn('[main] SFTP-Verzeichnis nicht gemerkt:', err.message)),
    (hostId) => hosts.getById(hostId),
  );
  // User-Settings wirken schon vor dem Unlock im Main (SFTP-Parallelitaet + Bandbreiten-Limits).
  applyUserSettings(userSettings!.get());
  sessionWindows = new SessionWindowManager(services);

  // Dialog-Broker: Plugin-Dialoge -> Renderer anzeigen, Antwort zurück.
  const pluginBroker = createPluginDialogBroker(emit);

  /** Oeffnet eine kurze SFTP-Session fuer EINE Plugin-Operation und schliesst sie danach. */
  const withSftp = async <T>(hostId: string, operate: (handle: string) => Promise<T>): Promise<T> => {
    const { handle } = await services.sftp.open(hostId);
    try {
      return await operate(handle);
    } finally {
      services.sftp.close(handle);
    }
  };

  // PluginManager mit App-Services verdrahten (Host-Fähigkeiten + Bridge).
  const pluginServices: PluginServices = {
    // Bei gesperrtem Tresor leer.
    hosts: () => hosts.list(),
    getUserSettings: () => userSettings?.get() ?? { ...USER_SETTINGS_DEFAULTS },
    getVaultSettings: () => vaultSettings?.get() ?? { ...VAULT_SETTINGS_DEFAULTS },
    openTerminal: async (hostId, command) => {
      const session = await services.ssh.connect(hostId, 80, 24, command);
      return { sessionId: session.id };
    },
    writeTerminal: async (sessionId, data) => services.ssh.write(sessionId, data),
    resizeTerminal: async (sessionId, cols, rows) => services.ssh.resize(sessionId, cols, rows),
    closeTerminal: async (sessionId) => services.ssh.disconnect(sessionId),
    onTerminalData: (sessionId, listener) => services.ssh.onText(sessionId, listener),
    onTerminalClose: (sessionId, listener) => services.ssh.onClose(sessionId, listener),
    setTerminalInput: (sessionId, isAllowed) => services.ssh.setInputAllowed(sessionId, isAllowed),
    takeTerminalInputFlag: (sessionId) => services.ssh.takeInputFlag(sessionId),
    showInTerminal: (sessionId, text) => services.ssh.show(sessionId, text),
    clearTerminalReplay: (sessionId) => services.ssh.clearReplay(sessionId),
    listSessions: () => services.ssh.listSessions(),
    exec: (hostId, command, timeoutMs, stdin) => services.ssh.exec(hostId, command, timeoutMs, stdin),
    sftpTransfer: async (direction, hostId, localPath, remotePath) => {
      const { handle } = await services.sftp.open(hostId);
      try {
        const transfer =
          direction === 'upload'
            ? services.sftp.upload(handle, localPath, remotePath)
            : services.sftp.download(handle, localPath, remotePath);
        // Handle bleibt offen, bis der Transfer fertig ist (Aufraeumen im sftp-Event-Sink).
        pluginTransferHandles.set(transfer.id, handle);
        return { id: transfer.id };
      } catch (err) {
        services.sftp.close(handle);
        throw err;
      }
    },
    sftpCancel: async (id) => services.sftp.cancel(id),
    sftpList: (hostId, path) =>
      withSftp(hostId, async (handle) => (await services.sftp.list(handle, path, false)).entries),
    sftpStat: (hostId, path) => withSftp(hostId, (handle) => services.sftp.stat(handle, path)),
    sftpMkdir: (hostId, path) => withSftp(hostId, (handle) => services.sftp.mkdir(handle, path)),
    sftpRename: (hostId, oldPath, newPath) =>
      withSftp(hostId, (handle) => services.sftp.rename(handle, oldPath, newPath)),
    sftpRemove: (hostId, path, recursive) =>
      withSftp(hostId, async (handle) => {
        const entry = await services.sftp.stat(handle, path);
        await services.sftp.remove(handle, path, entry.isDirectory, recursive);
      }),
    sftpReadFile: (hostId, path, encoding) =>
      withSftp(hostId, (handle) => services.sftp.readFile(handle, path, encoding)),
    sftpWriteFile: (hostId, path, data, encoding) =>
      withSftp(hostId, (handle) => services.sftp.writeFile(handle, path, data, encoding)),
    openWindow: async (url, opts) => ({
      id: sessionWindows!.openPanel(url, opts),
    }),
    closeWindow: async (id) => sessionWindows!.closeWindow(id),
    openTerminalWindow: async (hostId, command) => {
      const session = await services.ssh.connect(hostId, 80, 24, command);
      const id = sessionWindows!.openTerminalWindow(hostId, session.id);
      return { id, sessionId: session.id };
    },
    attachTerminalWindow: async (hostId, sessionId, shouldFocus) => ({
      id: sessionWindows!.attachTerminalWindow(hostId, sessionId, shouldFocus),
    }),
    openSftpWindow: async (hostId) => ({
      id: sessionWindows!.openSftpWindow(hostId),
    }),
    dialog: (request, plugin) => pluginBroker.show(request, plugin),
    emitToUi: (push) => emit(IpcChannels.pluginsIpcEvent, push),
  };
  plugins = new PluginManager(join(userData, 'plugins'), pluginServices);
  await plugins.recoverInterruptedInstalls();
  // Plugins sind optional: ein unlesbarer Plugin-Ordner darf den Start nicht verhindern.
  await plugins.loadAll().catch((err) => log.error('[main] Plugins konnten nicht geladen werden:', err));

  registerIpc(
    services,
    emit,
    () => emit(IpcChannels.vaultEvent, { type: 'locked' }),
    () => {
      autoLock.start();
      // Nach dem Entsperren die VaultSettings aus der geöffneten .kdbx laden.
      void reloadVaultSettings();
      // Alle Fenster laden ihre Host-Liste neu (sie ist bei gesperrtem Tresor leer).
      emit(IpcChannels.vaultEvent, { type: 'unlocked' });
    },
    plugins,
    pluginBroker,
    {
      getClipboardClearSeconds: () =>
        vaultSettings?.get().clipboardClearSeconds ?? VAULT_SETTINGS_DEFAULTS.clipboardClearSeconds,
    },
  );

  // Plugin-Installation und -Updates ueber GitHub-Releases.
  const pluginManager = plugins;
  const pluginToken = new GitHubTokenStore(join(userData, 'plugin-github-token.json'), electronSafeStorage);
  const pluginReleases = new GitHubReleaseClient(electronHttp, () => pluginToken.read());
  registerPluginRemoteIpc({
    installer: new RemotePluginInstaller(pluginManager, pluginReleases, join(userData, 'plugins')),
    updates: new PluginUpdateChecker(
      () => pluginManager.list(),
      pluginReleases,
      (name) => pluginManager.isMisplaced(name),
    ),
    token: pluginToken,
  });

  // Neue Terminal-/SFTP-Fenster öffnen (unbegrenzt parallel).
  ipcMain.on(IpcChannels.windowOpen, (_event, request: { kind: 'terminal' | 'sftp'; id: string }) => {
    sessionWindows?.open(request.kind, request.id);
  });

  // Benannte Session/Tab: OS-Fenstertitel des aufrufenden Fensters setzen.
  ipcMain.on(IpcChannels.windowSetTitle, (event, title: string) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && typeof title === 'string' && title.length > 0 && title.length <= 200) {
      win.setTitle(title);
    }
  });

  // Zuverlaessige Session-Trennung beim Fensterschliessen: Der Renderer meldet eine
  // selbst-erzeugte Ressource (SSH-Session oder SFTP-Handle) an sein Fenster. React-Unmount-
  // Cleanups laufen beim Schliessen eines Electron-Fensters nicht zuverlaessig -> hier im
  // Main-Process am `closed`-Event.
  const attachWindowCleanup = (event: Electron.IpcMainEvent, dispose: () => void): void => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) {
      return;
    }
    win.on('closed', dispose);
  };

  ipcMain.on(IpcChannels.windowAttachSession, (event, sessionId: string) => {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      return;
    }
    attachWindowCleanup(event, () => {
      void services.ssh.disconnect(sessionId);
    });
  });

  ipcMain.on(IpcChannels.windowAttachSftp, (event, handle: string) => {
    if (typeof handle !== 'string' || handle.length === 0) {
      return;
    }
    attachWindowCleanup(event, () => {
      services.sftp.close(handle);
    });
  });

  // Einstellungen, die im Main wirken.
  ipcMain.on(IpcChannels.settingsAutoLock, (_event, minutes: number) => {
    autoLock.setMinutes(minutes);
    log.info(`[main] auto-lock auf ${minutes} min gesetzt`);
  });
  ipcMain.on(IpcChannels.settingsSftpConcurrency, (_event, concurrency: number) => {
    services.sftp.setConcurrency(Math.max(1, Math.min(16, concurrency)));
  });

  // Schema-getriebene Settings (ipc-contracts): ein Handler fuer User UND Vault.
  ipcMain.handle(IpcChannels.settingsGet, async () => ({
    user: userSettings!.get(),
    vault: vaultSettings!.get(),
  }));
  ipcMain.handle(
    IpcChannels.settingsSet,
    async (
      _event,
      request: {
        scope: SettingsScope;
        patch: Partial<UserSettingsValues> | VaultSettingsPatch;
      },
    ) => {
      if (request.scope === 'user') {
        const values = await userSettings!.update(request.patch as Partial<UserSettingsValues>);
        emitSettings('user', values);
        // Latenz-Ziel bei Änderung sofort neu setzen.
        setPingTarget(values.pingTarget);
        // SFTP-Parallelitaet + Bandbreiten-Limits anwenden.
        applyUserSettings(values);
        return values;
      }
      const values = await withCauseLogging(vaultSettings!.update(request.patch as VaultSettingsPatch));
      applyVaultSettings(values);
      emitSettings('vault', values);
      return values;
    },
  );

  // Native Ordner-/Datei-Dialoge (für SettingDefinition type 'folder'/'file' und
  // "Herunterladen zu ..."). Immer an das aufrufende Fenster gebunden, damit der Dialog
  // modal ueber dem richtigen Fenster erscheint (auch bei Session-Fenstern).
  const dialogParent = (event: Electron.IpcMainInvokeEvent): BrowserWindow | null =>
    BrowserWindow.fromWebContents(event.sender);

  ipcMain.handle(IpcChannels.dialogPickFolder, async (event) => {
    const parent = dialogParent(event);
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory'],
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle(IpcChannels.dialogPickFile, async (event) => {
    const parent = dialogParent(event);
    const options: Electron.OpenDialogOptions = { properties: ['openFile'] };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle(IpcChannels.dialogSaveFile, async (event, request: { suggestedName?: string } | undefined) => {
    const parent = dialogParent(event);
    // Nur den Dateinamen uebernehmen: ein vom Renderer geschickter Pfad darf das
    // Zielverzeichnis nicht vorgeben.
    const suggested = request?.suggestedName ? basename(request.suggestedName) : undefined;
    const options: Electron.SaveDialogOptions = {
      ...(suggested ? { defaultPath: suggested } : {}),
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    };
    const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  });

  // System-Ressourcen fuer die Statusleiste (CPU, RAM, GPU, Speicher).
  ipcMain.handle(IpcChannels.systemGetStats, () => collectSystemStats());

  // Installierte App-Version kommt aus dem Main-Process (nicht aus dem Renderer-Build).
  ipcMain.handle(IpcChannels.appVersion, () => app.getVersion());

  // Zwischenablage ueber Electron-Main: write/read funktionieren unabhaengig vom
  // Renderer-Fokus. Der Clipboard-Guard nutzt das, um kopierte Passwoerter zuverlaessig
  // nach der konfigurierten Zeit wieder aus der Zwischenablage zu entfernen.
  ipcMain.handle(IpcChannels.clipboardWrite, (_event, text: string) => {
    if (typeof text === 'string') {
      clipboard.writeText(text);
    }
  });
  ipcMain.handle(IpcChannels.clipboardRead, () => clipboard.readText());

  // GitHub-Update-Check (beim App-Start vom Renderer abgefragt, nicht-blockierend).
  // `canAutoUpdate` sagt der UI, ob sie das Update selbst laden darf oder auf die
  // Release-Seite verweisen muss (.deb / Dev-Modus).
  const checkForUpdate = (): ReturnType<ReleaseChecker['check']> =>
    releaseChecker.check(
      app.getVersion(),
      autoUpdates.isSupported(),
      resolveUpdateChannel(userSettings?.get().updateChannel, app.getVersion()),
    );
  ipcMain.handle(IpcChannels.updateCheck, () => checkForUpdate());
  // Einmaliger Check nach einer Kanal-Aenderung (gleiches Ergebnis wie update:check).
  ipcMain.handle(IpcChannels.updateCheckNow, () => checkForUpdate());
  ipcMain.on(IpcChannels.updateOpen, (_event, url: string) => {
    if (typeof url === 'string' && /^https:\/\//.test(url)) {
      void shell.openExternal(url);
    }
  });

  // In-App-Update: Download anstossen bzw. das geladene Paket installieren (App startet neu).
  ipcMain.handle(IpcChannels.updateDownload, () => autoUpdates.download());
  ipcMain.on(IpcChannels.updateInstall, () => {
    // Vor dem Neustart alle Verbindungen sauber schliessen und den Tresor sperren.
    sessionWindows?.closeAll();
    void services.ssh?.dispose();
    void services.sftp?.dispose();
    services.vault?.lock();
    autoUpdates.install();
  });

  mainWindow = createMainWindow();
  log.info('[main] window created');
});

/** So lange darf ein haengender Schreibvorgang (z.B. totes Netzlaufwerk) das Beenden hoechstens aufhalten. */
const MAX_QUIT_DELAY_MS = 10_000;
let quitDeadline: number | undefined;

// Beim Beenden alle Verbindungen schließen und entschlüsseltes Material verwerfen.
app.on('before-quit', (event) => {
  sessionWindows?.closeAll();
  void services.ssh?.dispose();
  void services.sftp?.dispose();
  // Ein Schreibvorgang dauert wegen der Schluesselableitung rund eine halbe Sekunde. Laeuft noch einer,
  // erst abwarten: sonst ginge die letzte Aenderung verloren. Danach loest quit() dieses Ereignis erneut aus.
  const pending = pendingVaultAccess();
  quitDeadline ??= Date.now() + MAX_QUIT_DELAY_MS;
  const remaining = quitDeadline - Date.now();
  if (pending && remaining > 0) {
    event.preventDefault();
    void Promise.race([pending, new Promise((resolve) => setTimeout(resolve, remaining))]).then(() => app.quit());
    return;
  }
  services.vault?.lock();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
