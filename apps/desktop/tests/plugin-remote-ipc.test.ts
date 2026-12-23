import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IpcChannels, type PluginInstallPreview, type PluginRemoteResult } from '@ssh-central/ipc-contracts';

type IpcHandler = (...args: unknown[]) => unknown;
const mocks = vi.hoisted(() => {
  const lines: unknown[][] = [];
  const record = (...args: unknown[]): void => void lines.push(args);
  return { handlers: new Map<string, IpcHandler>(), lines, log: { info: record, warn: record, error: record } };
});
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: IpcHandler) => mocks.handlers.set(channel, fn) },
}));
vi.mock('electron-log', () => ({ default: mocks.log }));

import { registerPluginRemoteIpc } from '../src/main/ipc/plugin-remote.ipc.js';
import { GitHubReleaseClient } from '../src/main/plugin/github-releases.js';
import { GitHubTokenStore } from '../src/main/plugin/github-token-store.js';
import { PluginUpdateChecker } from '../src/main/plugin/plugin-update-checker.js';
import { RemotePluginInstaller } from '../src/main/plugin/remote-installer.js';
import { API, fakeHttp, hasToken, releaseRoutes, type FakeRoute } from './helpers/fake-github.js';
import { makePluginManager, pluginFiles, zipBuffer } from './helpers/plugin-fixtures.js';
import { fakeSafeStorage } from './helpers/safe-storage.js';

const TOKEN = 'github_pat_streng_geheim';
let dir: string;
let routes: Record<string, FakeRoute>;
let requests: ReturnType<typeof fakeHttp>['requests'];
const responses: unknown[] = [];

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const response = await mocks.handlers.get(channel)!({}, ...args);
  responses.push(response);
  return response as T;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plugin-remote-ipc-'));
  routes = releaseRoutes({ version: '1.0.0', zip: zipBuffer(pluginFiles()), token: TOKEN });
  const fake = fakeHttp(routes);
  requests = fake.requests;
  mocks.lines.length = 0;
  responses.length = 0;
  const manager = makePluginManager(join(dir, 'plugins'));
  const token = new GitHubTokenStore(join(dir, 'token.json'), () => fakeSafeStorage());
  const releases = new GitHubReleaseClient(fake.http, () => token.read());
  registerPluginRemoteIpc({
    installer: new RemotePluginInstaller(manager, releases, join(dir, 'plugins')),
    updates: new PluginUpdateChecker(() => manager.list(), releases),
    token,
  });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('Plugin-Remote-IPC', () => {
  it('installiert und prueft ein privates Repo, ohne den Token preiszugeben', async () => {
    const request = { kind: 'install', url: 'https://github.com/acme/demo' };
    expect(await invoke(IpcChannels.pluginsRemotePrepare, request)).toEqual({ ok: false, code: 'notFoundOrPrivate' });

    expect(await invoke(IpcChannels.pluginsTokenSet, TOKEN)).toEqual({ ok: true, value: { configured: true } });
    expect(await invoke(IpcChannels.pluginsTokenStatus)).toEqual({ configured: true });
    const prepared = await invoke<PluginRemoteResult<PluginInstallPreview>>(IpcChannels.pluginsRemotePrepare, request);
    if (!prepared.ok) throw new Error(prepared.code);
    expect(await invoke(IpcChannels.pluginsRemoteCommit, prepared.value.ticket)).toMatchObject({
      ok: true,
      value: [{ name: 'demo', repo: 'acme/demo', approved: true }],
    });
    expect(await invoke(IpcChannels.pluginsUpdatesCheck)).toMatchObject([{ name: 'demo', available: false }]);

    // Unerwarteter Fehler, dessen Meldung den Token enthaelt.
    routes[`${API}/repos/acme/demo/releases/latest`] = () => {
      throw new Error(`Header Authorization: ${TOKEN}`);
    };
    expect(await invoke(IpcChannels.pluginsUpdatesCheck)).toMatchObject([{ error: 'network' }]);
    expect(await invoke(IpcChannels.pluginsTokenSet, `${TOKEN} kaputt`)).toMatchObject({ code: 'tokenRejected' });
    expect(await invoke(IpcChannels.pluginsTokenClear)).toEqual({ configured: false });

    const carriers = requests.filter(hasToken);
    expect(carriers.length).toBeGreaterThan(0);
    expect(carriers.every((entry) => new URL(entry.url).host === 'api.github.com')).toBe(true);
    expect(JSON.stringify(responses)).not.toContain(TOKEN);
    expect(mocks.lines.length).toBeGreaterThan(0);
    const logged = mocks.lines.flat().map((entry) => (entry instanceof Error ? `${entry.stack}` : String(entry)));
    expect(logged.join('\n')).not.toContain(TOKEN);
  });

  it.each<[unknown, string]>([
    [undefined, 'invalidUrl'],
    [null, 'invalidUrl'],
    ['install', 'invalidUrl'],
    [{ kind: 'install' }, 'invalidUrl'],
    [{ kind: 'install', url: 42 }, 'invalidUrl'],
    [{ kind: 'install', url: 'https://evil.com/a/b' }, 'invalidUrl'],
    [{ kind: 'update', name: '../x' }, 'noSource'],
    [{ kind: 'update', name: {} }, 'noSource'],
    [{ kind: 'sonstiges', name: 'demo' }, 'invalidUrl'],
  ])('lehnt die Anfrage %j ab', async (request, code) => {
    expect(await invoke(IpcChannels.pluginsRemotePrepare, request)).toEqual({ ok: false, code });
    expect(requests).toEqual([]);
  });

  it('verraet auch bei Kanaelen ohne Ergebnistyp keine Rohmeldungen', async () => {
    const fail = async (): Promise<never> => {
      throw new Error('EACCES: /home/geheim/token.json');
    };
    const broken = { cancel: fail, check: fail, status: fail, clear: fail };
    registerPluginRemoteIpc({ installer: broken, updates: broken, token: broken } as never);
    for (const channel of [
      IpcChannels.pluginsRemoteCancel,
      IpcChannels.pluginsUpdatesCheck,
      IpcChannels.pluginsTokenStatus,
      IpcChannels.pluginsTokenClear,
    ]) {
      await expect(invoke(channel, 'ticket')).rejects.toThrow(/^Plugin-Update: unknown$/);
    }
    expect(JSON.stringify(mocks.lines)).not.toContain('geheim');
  });

  it('prueft Tickets zur Laufzeit', async () => {
    for (const ticket of [undefined, 42, {}, 'unbekannt', '__proto__']) {
      expect(await invoke(IpcChannels.pluginsRemoteCommit, ticket)).toEqual({ ok: false, code: 'ticketExpired' });
      expect(await invoke(IpcChannels.pluginsRemoteCancel, ticket)).toBeUndefined();
    }
  });
});
