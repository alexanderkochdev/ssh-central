import { ipcMain } from 'electron';
import log from 'electron-log';
import { IpcChannels, type PluginPrepareRequest, type PluginRemoteResult } from '@ssh-central/ipc-contracts';
import type { GitHubTokenStore } from '../plugin/github-token-store.js';
import { isValidPluginId } from '../plugin/plugin-id.js';
import type { PluginUpdateChecker } from '../plugin/plugin-update-checker.js';
import { PluginRemoteError } from '../plugin/remote-error.js';
import type { RemotePluginInstaller } from '../plugin/remote-installer.js';

export interface PluginRemoteServices {
  installer: RemotePluginInstaller;
  updates: PluginUpdateChecker;
  token: GitHubTokenStore;
}

/** Installation per URL, Update-Pruefung und GitHub-Token. Der Renderer erhaelt nur Fehlercodes. */
export function registerPluginRemoteIpc({ installer, updates, token }: PluginRemoteServices): void {
  ipcMain.handle(IpcChannels.pluginsRemotePrepare, (_event, request: unknown) =>
    toResult('prepare', async () => installer.prepare(parsePrepareRequest(request))),
  );
  ipcMain.handle(IpcChannels.pluginsRemoteCommit, (_event, ticket: unknown) =>
    toResult('commit', async () => {
      if (typeof ticket !== 'string') throw new PluginRemoteError('ticketExpired');
      return installer.commit(ticket);
    }),
  );
  ipcMain.handle(IpcChannels.pluginsRemoteCancel, async (_event, ticket: unknown) => {
    if (typeof ticket === 'string') await withoutDetails('cancel', () => installer.cancel(ticket));
  });
  ipcMain.handle(IpcChannels.pluginsUpdatesCheck, () => withoutDetails('check', () => updates.check()));

  ipcMain.handle(IpcChannels.pluginsTokenStatus, () => withoutDetails('token:status', () => token.status()));
  ipcMain.handle(IpcChannels.pluginsTokenSet, (_event, value: unknown) =>
    toResult('token:set', () => token.set(value)),
  );
  ipcMain.handle(IpcChannels.pluginsTokenClear, () => withoutDetails('token:clear', () => token.clear()));
}

function parsePrepareRequest(value: unknown): PluginPrepareRequest {
  const request = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  if (request.kind === 'install' && typeof request.url === 'string') {
    return { kind: 'install', url: request.url };
  }
  if (request.kind === 'update' && isValidPluginId(request.name)) {
    return { kind: 'update', name: request.name };
  }
  throw new PluginRemoteError(request.kind === 'update' ? 'noSource' : 'invalidUrl');
}

async function toResult<T>(action: string, task: () => Promise<T>): Promise<PluginRemoteResult<T>> {
  try {
    return { ok: true, value: await task() };
  } catch (err) {
    if (err instanceof PluginRemoteError) {
      log.warn(`[plugins] ${action} abgelehnt: ${err.code}`);
      return { ok: false, code: err.code };
    }
    logWithoutDetails(action, err);
    return { ok: false, code: 'unknown' };
  }
}

/** Fuer Kanaele ohne Ergebnistyp: Electron reicht Fehlermeldungen sonst im Klartext an den Renderer. */
async function withoutDetails<T>(action: string, task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (err) {
    logWithoutDetails(action, err);
    throw new PluginRemoteError('unknown');
  }
}

/** Fremde Meldungen koennten Eingaben oder Pfade enthalten: nur Typ und Systemcode protokollieren. */
function logWithoutDetails(action: string, err: unknown): void {
  const { name, code } = err as NodeJS.ErrnoException;
  log.error(`[plugins] ${action} fehlgeschlagen: ${name} ${code ?? ''}`);
}
