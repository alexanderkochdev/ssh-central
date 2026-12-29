import { ipcMain, dialog } from 'electron';
import { IpcChannels } from '@ssh-central/ipc-contracts';
import type {
  PluginApprovalRequest,
  PluginDialogRequest,
  PluginInstallDialogLabels,
  PluginPermission,
  PluginPermissionRequest,
  PluginSecretKeyRequest,
  PluginSecretSetRequest,
  PluginSetEnabledRequest,
  PluginSetOptionsRequest,
  PluginStorageKeyRequest,
  PluginStorageSetRequest,
  PluginTabRequest,
} from '@ssh-central/ipc-contracts';
import type { PluginManager } from '../plugin/plugin-manager.js';
import { assertPluginId } from '../plugin/plugin-id.js';
import type { Send } from './types.js';

export type PluginDialogBroker = ReturnType<typeof createPluginDialogBroker>;

/** Router fuer Plugin-Dialoge: sendet an den Renderer und wartet auf die Antwort. */
export function createPluginDialogBroker(send: Send) {
  const pending = new Map<string, (value: string | boolean | null) => void>();
  const recent = new Map<string, number[]>();
  let seq = 0;
  const LIMIT = 8;
  const WINDOW_MS = 5000;

  function show(request: Omit<PluginDialogRequest, 'plugin'>, plugin: string): Promise<string | boolean | null> {
    const now = Date.now();
    const times = (recent.get(plugin) ?? []).filter((t) => now - t < WINDOW_MS);
    if (times.length >= LIMIT) {
      return Promise.reject(new Error('Zu viele Dialoge in kurzer Zeit.'));
    }
    recent.set(plugin, [...times, now]);
    return new Promise((resolve) => {
      const requestId = `dlg-${++seq}`;
      pending.set(requestId, resolve);
      send(IpcChannels.pluginsUiDialog, { requestId, plugin, request });
    });
  }

  function resolve(requestId: string, value: string | boolean | null): void {
    pending.get(requestId)?.(value);
    pending.delete(requestId);
  }

  return { show, resolve };
}

/** Registriert die Plugin-Ipc-Handler (Installation, Verwaltung, Bridge, Secrets, Storage, Berechtigungen). */
export function registerPluginsIpc(plugins: PluginManager, broker: ReturnType<typeof createPluginDialogBroker>): void {
  ipcMain.handle(IpcChannels.pluginsList, () => plugins.list());

  ipcMain.handle(IpcChannels.pluginsInstall, async (_event, labels?: PluginInstallDialogLabels) => {
    const result = await dialog.showOpenDialog({
      title: String(labels?.title ?? 'SSH Central Plugin'),
      properties: ['openFile'],
      filters: [{ name: String(labels?.fileType ?? 'ZIP'), extensions: ['zip'] }],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return plugins.list();
    }
    await plugins.installFromZip(result.filePaths[0]!);
    return plugins.list();
  });

  ipcMain.handle(IpcChannels.pluginsUninstall, async (_event, name: string) => {
    await plugins.uninstall(assertPluginId(name));
    await plugins.loadAll();
    return plugins.list();
  });

  ipcMain.handle(IpcChannels.pluginsSetEnabled, async (_event, request: PluginSetEnabledRequest) => {
    await plugins.setEnabled(assertPluginId(request?.name), request?.enabled === true);
    return plugins.list();
  });

  ipcMain.handle(IpcChannels.pluginsGetTab, async (_event, request: PluginTabRequest) =>
    plugins.getTab(assertPluginId(request?.plugin), request?.tabId),
  );

  ipcMain.on(
    IpcChannels.pluginsTabFocus,
    (_event, request: PluginTabRequest & { type: 'opened' | 'closed' | 'focused' | 'blurred' }) => {
      try {
        plugins.setTabFocus(assertPluginId(request?.plugin), request?.tabId, request?.type);
      } catch {
        // Ungueltige IDs aus dem Renderer werden still verworfen (kein Zustandsbezug vorhanden).
      }
    },
  );

  ipcMain.handle(IpcChannels.pluginsIpcInvoke, async (_event, request) => plugins.invokeIpc(request));

  ipcMain.on(
    IpcChannels.pluginsDialogResponse,
    (_event, response: { requestId: string; value: string | boolean | null }) => {
      broker.resolve(response.requestId, response.value);
    },
  );

  // ------------------------------------------------------------ Secrets
  ipcMain.handle(IpcChannels.pluginsSecretSet, async (_event, request: PluginSecretSetRequest) =>
    plugins.secretSet(assertPluginId(request?.plugin), request?.key, request?.value),
  );
  ipcMain.handle(IpcChannels.pluginsSecretGet, async (_event, request: PluginSecretKeyRequest) =>
    plugins.secretGet(assertPluginId(request?.plugin), request?.key),
  );
  ipcMain.handle(IpcChannels.pluginsSecretDelete, async (_event, request: PluginSecretKeyRequest) =>
    plugins.secretDelete(assertPluginId(request?.plugin), request?.key),
  );
  ipcMain.handle(IpcChannels.pluginsSecretList, async (_event, plugin: string) =>
    plugins.secretList(assertPluginId(plugin)),
  );

  // ------------------------------------------------------------ Persistenz
  ipcMain.handle(IpcChannels.pluginsStorageSet, async (_event, request: PluginStorageSetRequest) =>
    plugins.storageSet(assertPluginId(request?.plugin), request?.key, request?.value),
  );
  ipcMain.handle(IpcChannels.pluginsStorageGet, async (_event, request: PluginStorageKeyRequest) =>
    plugins.storageGet(assertPluginId(request?.plugin), request?.key),
  );
  ipcMain.handle(IpcChannels.pluginsStorageDelete, async (_event, request: PluginStorageKeyRequest) =>
    plugins.storageDelete(assertPluginId(request?.plugin), request?.key),
  );
  ipcMain.handle(IpcChannels.pluginsStorageClear, async (_event, plugin: string) => {
    await plugins.clearPluginData(assertPluginId(plugin));
  });

  // ------------------------------------------------------------ Berechtigungen
  ipcMain.handle(IpcChannels.pluginsLogs, (_event, plugin?: string) =>
    plugins.getLogs(plugin === undefined ? undefined : assertPluginId(plugin)),
  );

  ipcMain.handle(IpcChannels.pluginsPermissionsList, () => {
    const out: Record<string, PluginPermission[]> = {};
    for (const p of plugins.list()) {
      out[p.name] = p.permissions;
    }
    return out;
  });
  ipcMain.handle(IpcChannels.pluginsPermissionGrant, async (_event, request: PluginPermissionRequest) => {
    await plugins.grantPermission(assertPluginId(request?.plugin), request?.permission);
  });
  ipcMain.handle(IpcChannels.pluginsPermissionRevoke, async (_event, request: PluginPermissionRequest) => {
    await plugins.revokePermission(assertPluginId(request?.plugin), request?.permission);
  });

  // ------------------------------------------------------------ Optionen (pro Plugin)
  ipcMain.handle(IpcChannels.pluginsOptionsSet, async (_event, request: PluginSetOptionsRequest) => {
    await plugins.setOptions(assertPluginId(request?.plugin), request?.options ?? {});
    return plugins.list();
  });

  // ------------------------------------------------------------ Freigabe (Zustimmung)
  // Der Plugin-Code laeuft erst NACH dieser Freigabe (siehe PluginManager.loadAll).
  ipcMain.handle(IpcChannels.pluginsApprove, async (_event, request: PluginApprovalRequest) => {
    await plugins.approve(assertPluginId(request?.name));
    await plugins.loadAll();
    return plugins.list();
  });
  ipcMain.handle(IpcChannels.pluginsDeny, async (_event, request: PluginApprovalRequest) => {
    await plugins.deny(assertPluginId(request?.name));
    await plugins.loadAll();
    return plugins.list();
  });
}
