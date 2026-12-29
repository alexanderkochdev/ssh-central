import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  IpcChannels,
  type AutoUpdateState,
  type PluginIpcPush,
  type SettingsChangedPayload,
  type SettingsGetResult,
  type SshCentralApi,
  type UserSettingsValues,
  type VaultSettingsValues,
} from '@ssh-central/ipc-contracts';

/**
 * Exponiert die typisierte `window.api` via contextBridge. Der Renderer erhält ausschließlich
 * diese schlanke API - kein direkter Zugriff auf Electron-, Node- oder Filesystem-Module.
 */
const api: SshCentralApi = {
  vault: {
    status: () => ipcRenderer.invoke(IpcChannels.vaultStatus),
    list: () => ipcRenderer.invoke(IpcChannels.vaultList),
    switch: (name) => ipcRenderer.invoke(IpcChannels.vaultSwitch, name),
    create: (request) => ipcRenderer.invoke(IpcChannels.vaultCreate, request),
    unlock: (request) => ipcRenderer.invoke(IpcChannels.vaultUnlock, request),
    lock: () => ipcRenderer.invoke(IpcChannels.vaultLock),
    changeMasterPassword: (request) => ipcRenderer.invoke(IpcChannels.vaultChangeMasterPassword, request),
    entries: {
      list: () => ipcRenderer.invoke(IpcChannels.vaultEntriesList),
      create: (request) => ipcRenderer.invoke(IpcChannels.vaultEntryCreate, request),
      update: (request) => ipcRenderer.invoke(IpcChannels.vaultEntryUpdate, request),
      remove: (request) => ipcRenderer.invoke(IpcChannels.vaultEntryDelete, request),
      get: (request) => ipcRenderer.invoke(IpcChannels.vaultEntryGet, request),
    },
    keys: {
      generate: (request) => ipcRenderer.invoke(IpcChannels.vaultKeyGenerate, request),
      import: (request) => ipcRenderer.invoke(IpcChannels.vaultKeyImport, request),
      update: (request) => ipcRenderer.invoke(IpcChannels.vaultKeyUpdate, request),
      copyPrivate: (request) => ipcRenderer.invoke(IpcChannels.vaultKeyCopyPrivate, request),
    },
  },
  hosts: {
    list: () => ipcRenderer.invoke(IpcChannels.hostsList),
    upsert: (request) => ipcRenderer.invoke(IpcChannels.hostsUpsert, request),
    remove: (request) => ipcRenderer.invoke(IpcChannels.hostsDelete, request),
  },
  ssh: {
    connect: (request) => ipcRenderer.invoke(IpcChannels.sshConnect, request),
    attach: (request) => ipcRenderer.invoke(IpcChannels.sshAttach, request),
    disconnect: (request) => ipcRenderer.invoke(IpcChannels.sshDisconnect, request),
    resize: (request) => ipcRenderer.invoke(IpcChannels.sshResize, request),
    write: (request) => ipcRenderer.invoke(IpcChannels.sshWrite, request),
    listSessions: () => ipcRenderer.invoke(IpcChannels.sshListSessions),
    exec: (request) => ipcRenderer.invoke(IpcChannels.sshExec, request),
  },
  sftp: {
    open: (request) => ipcRenderer.invoke(IpcChannels.sftpOpen, request),
    close: (request) => ipcRenderer.invoke(IpcChannels.sftpClose, request),
    openRemote: (request) => ipcRenderer.invoke(IpcChannels.sftpOpenRemote, request),
    createFile: (request) => ipcRenderer.invoke(IpcChannels.sftpCreateFile, request),
    list: (request) => ipcRenderer.invoke(IpcChannels.sftpList, request),
    mkdir: (request) => ipcRenderer.invoke(IpcChannels.sftpMkdir, request),
    rename: (handle, oldPath, newPath) => ipcRenderer.invoke(IpcChannels.sftpRename, { handle, oldPath, newPath }),
    remove: (handle, path, isDirectory) => ipcRenderer.invoke(IpcChannels.sftpRemove, { handle, path, isDirectory }),
    upload: (request) => ipcRenderer.invoke(IpcChannels.sftpUpload, request),
    download: (request) => ipcRenderer.invoke(IpcChannels.sftpDownload, request),
    cancel: (request) => ipcRenderer.invoke(IpcChannels.sftpCancel, request),
    setBatchTotal: (request) => ipcRenderer.invoke(IpcChannels.sftpSetBatchTotal, request),
  },
  fs: {
    home: () => ipcRenderer.invoke(IpcChannels.fsHome),
    listDrives: () => ipcRenderer.invoke(IpcChannels.fsListDrives),
    listLocal: (request) => ipcRenderer.invoke(IpcChannels.fsListLocal, request),
    mkdirLocal: (request) => ipcRenderer.invoke(IpcChannels.fsMkdirLocal, request),
    deleteLocal: (request) => ipcRenderer.invoke(IpcChannels.fsDeleteLocal, request),
    renameLocal: (request) => ipcRenderer.invoke(IpcChannels.fsRenameLocal, request),
    openPath: (path) => ipcRenderer.invoke(IpcChannels.fsOpenPath, path),
    listOpeners: () => ipcRenderer.invoke(IpcChannels.fsListOpeners),
    openWith: (request) => ipcRenderer.invoke(IpcChannels.fsOpenWith, request),
    createFileLocal: (path) => ipcRenderer.invoke(IpcChannels.fsCreateFileLocal, path),
    openInVscode: (request) => ipcRenderer.invoke(IpcChannels.fsOpenInVscode, request),
    // Drag&Drop aus dem Betriebssystem: File.path existiert ab Electron 32 nicht mehr.
    pathForFile: (file) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return ''; // Kein echter Datei-Drop (z.B. Text/Bild aus dem Browser).
      }
    },
  },
  windows: {
    openTerminal: (hostId) =>
      ipcRenderer.send(IpcChannels.windowOpen, {
        kind: 'terminal',
        id: hostId,
      }),
    openSftp: (hostId) => ipcRenderer.send(IpcChannels.windowOpen, { kind: 'sftp', id: hostId }),
    setTitle: (title) => ipcRenderer.send(IpcChannels.windowSetTitle, title),
    attachSession: (sessionId) => ipcRenderer.send(IpcChannels.windowAttachSession, sessionId),
    attachSftp: (handle) => ipcRenderer.send(IpcChannels.windowAttachSftp, handle),
  },
  settings: {
    getUser: async () => ((await ipcRenderer.invoke(IpcChannels.settingsGet)) as SettingsGetResult).user,
    getVault: async () => ((await ipcRenderer.invoke(IpcChannels.settingsGet)) as SettingsGetResult).vault,
    setUser: async (patch) =>
      (await ipcRenderer.invoke(IpcChannels.settingsSet, {
        scope: 'user',
        patch,
      })) as UserSettingsValues,
    setVault: async (patch) =>
      (await ipcRenderer.invoke(IpcChannels.settingsSet, {
        scope: 'vault',
        patch,
      })) as VaultSettingsValues,
    onChanged: (handler: (payload: SettingsChangedPayload) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: SettingsChangedPayload) => handler(payload);
      ipcRenderer.on(IpcChannels.settingsChanged, listener);
      return () => ipcRenderer.removeListener(IpcChannels.settingsChanged, listener);
    },
    setAutoLock: (minutes) => ipcRenderer.send(IpcChannels.settingsAutoLock, minutes),
    setSftpConcurrency: (concurrency) => ipcRenderer.send(IpcChannels.settingsSftpConcurrency, concurrency),
  },
  app: {
    getVersion: () => ipcRenderer.invoke(IpcChannels.appVersion),
  },
  dialog: {
    pickFolder: () => ipcRenderer.invoke(IpcChannels.dialogPickFolder),
    pickFile: () => ipcRenderer.invoke(IpcChannels.dialogPickFile),
    saveFile: (request) => ipcRenderer.invoke(IpcChannels.dialogSaveFile, request),
  },
  system: {
    getStats: () => ipcRenderer.invoke(IpcChannels.systemGetStats),
  },
  clipboard: {
    write: (text) => ipcRenderer.invoke(IpcChannels.clipboardWrite, text),
    read: () => ipcRenderer.invoke(IpcChannels.clipboardRead),
  },
  update: {
    check: () => ipcRenderer.invoke(IpcChannels.updateCheck),
    checkNow: () => ipcRenderer.invoke(IpcChannels.updateCheckNow),
    open: (url) => ipcRenderer.send(IpcChannels.updateOpen, url),
    download: () => ipcRenderer.invoke(IpcChannels.updateDownload),
    install: () => ipcRenderer.send(IpcChannels.updateInstall),
    onState: (handler: (state: AutoUpdateState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: AutoUpdateState) => handler(state);
      ipcRenderer.on(IpcChannels.updateState, listener);
      return () => ipcRenderer.removeListener(IpcChannels.updateState, listener);
    },
  },
  plugins: {
    list: () => ipcRenderer.invoke(IpcChannels.pluginsList),
    install: (labels) => ipcRenderer.invoke(IpcChannels.pluginsInstall, labels),
    uninstall: (name) => ipcRenderer.invoke(IpcChannels.pluginsUninstall, name),
    setEnabled: (request) => ipcRenderer.invoke(IpcChannels.pluginsSetEnabled, request),
    getTab: (request) => ipcRenderer.invoke(IpcChannels.pluginsGetTab, request),
    invoke: (request) => ipcRenderer.invoke(IpcChannels.pluginsIpcInvoke, request),
    onIpc: (handler) => {
      const listener = (_event: Electron.IpcRendererEvent, push: PluginIpcPush) => handler(push);
      ipcRenderer.on(IpcChannels.pluginsIpcEvent, listener);
      return () => ipcRenderer.removeListener(IpcChannels.pluginsIpcEvent, listener);
    },
    dialog: (request) => ipcRenderer.invoke(IpcChannels.pluginsDialog, request),
    dialogResponse: (requestId, value) => ipcRenderer.send(IpcChannels.pluginsDialogResponse, { requestId, value }),
    setTabFocus: (request) => ipcRenderer.send(IpcChannels.pluginsTabFocus, request),
    permissionsList: () => ipcRenderer.invoke(IpcChannels.pluginsPermissionsList),
    grantPermission: (request) => ipcRenderer.invoke(IpcChannels.pluginsPermissionGrant, request),
    revokePermission: (request) => ipcRenderer.invoke(IpcChannels.pluginsPermissionRevoke, request),
    setOptions: (request) => ipcRenderer.invoke(IpcChannels.pluginsOptionsSet, request),
    approve: (request) => ipcRenderer.invoke(IpcChannels.pluginsApprove, request),
    deny: (request) => ipcRenderer.invoke(IpcChannels.pluginsDeny, request),
    storageClear: (plugin) => ipcRenderer.invoke(IpcChannels.pluginsStorageClear, plugin),
    getLogs: (plugin) => ipcRenderer.invoke(IpcChannels.pluginsLogs, plugin),
    prepareRemote: (request) => ipcRenderer.invoke(IpcChannels.pluginsRemotePrepare, request),
    commitRemote: (ticket) => ipcRenderer.invoke(IpcChannels.pluginsRemoteCommit, ticket),
    cancelRemote: (ticket) => ipcRenderer.invoke(IpcChannels.pluginsRemoteCancel, ticket),
    checkUpdates: () => ipcRenderer.invoke(IpcChannels.pluginsUpdatesCheck),
    tokenStatus: () => ipcRenderer.invoke(IpcChannels.pluginsTokenStatus),
    setToken: (token) => ipcRenderer.invoke(IpcChannels.pluginsTokenSet, token),
    clearToken: () => ipcRenderer.invoke(IpcChannels.pluginsTokenClear),
  },
  onEvent: (channel, handler) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => handler(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
};

contextBridge.exposeInMainWorld('api', api);
