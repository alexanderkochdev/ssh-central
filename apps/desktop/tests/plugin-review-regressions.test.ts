import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, promises } from 'node:fs';
import { cp, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginInstallPreview } from '@ssh-central/ipc-contracts';
import type { HttpPort } from '../src/main/plugin/github-http.js';
import { GitHubReleaseClient } from '../src/main/plugin/github-releases.js';
import type { PluginManager, PluginServices } from '../src/main/plugin/plugin-manager.js';
import type { PluginApi } from '../src/main/plugin/types.js';
import { RemotePluginInstaller } from '../src/main/plugin/remote-installer.js';
import { CDN, fakeHttp, releaseRoutes, type FakeRoute } from './helpers/fake-github.js';
import {
  makePluginManager,
  pluginFiles,
  runningVersion,
  seedPlugin,
  zipBuffer,
  type PluginFixture,
} from './helpers/plugin-fixtures.js';
import { fakeSafeStorage } from './helpers/safe-storage.js';

/** Regressionstests zum Review der Plugin-Installation. */

let dir: string;
const globals = globalThis as { __api?: PluginApi };
const KEEP_API = `globalThis.__api = api;`;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'plugin-review-')));
});
afterEach(async () => {
  vi.restoreAllMocks();
  delete globals.__api;
  await rm(dir, { recursive: true, force: true });
});

const zip = (fixture: PluginFixture): Buffer => zipBuffer(pluginFiles({ version: '2.0.0', ...fixture }));
const failsWith = (code: string) => ({ code });

async function start(
  fixture: PluginFixture,
  approved = true,
  services: Partial<PluginServices> = {},
): Promise<PluginManager> {
  await seedPlugin(dir, fixture, approved);
  const manager = makePluginManager(dir, services);
  await manager.loadAll();
  return manager;
}

async function restart(): Promise<PluginManager> {
  const manager = makePluginManager(dir);
  await manager.recoverInterruptedInstalls();
  await manager.loadAll();
  return manager;
}

const read = (file: string): Promise<unknown> => readFile(join(dir, file), 'utf8').then(JSON.parse);
const leftovers = async (): Promise<string[]> =>
  (await readdir(dir)).filter((name) => /^\.(install|staged|backup)-/.test(name));

function openDialog(): { services: Partial<PluginServices>; answer: (value: boolean) => Promise<void> } {
  let resolve: (value: boolean) => void = () => {};
  return {
    services: { dialog: () => new Promise((done) => (resolve = done)) },
    answer: async (value) => {
      resolve(value);
      await new Promise((done) => setTimeout(done, 20));
    },
  };
}

/** Laesst passende Umbenennungen dauerhaft mit einem Windows-Fehlercode scheitern. */
function blockRename(matches: (from: string, to: string) => boolean): () => void {
  const original = promises.rename;
  const spy = vi.spyOn(promises, 'rename').mockImplementation(async (from, to) => {
    if (matches(String(from), String(to))) throw Object.assign(new Error('gesperrt'), { code: 'EPERM' });
    return original(from, to);
  });
  return () => spy.mockRestore();
}

function remote(manager: PluginManager, routes: Record<string, FakeRoute>, beforeDownload?: () => Promise<void>) {
  const fake = fakeHttp(routes);
  const http: HttpPort = async (request) => {
    if (request.url.startsWith(CDN)) await beforeDownload?.();
    return fake.http(request);
  };
  return new RemotePluginInstaller(manager, new GitHubReleaseClient(http, async () => null), dir);
}

const release = (fixture: PluginFixture, repo = 'acme/demo'): Record<string, FakeRoute> =>
  releaseRoutes({ repo, version: fixture.version ?? '2.0.0', zip: zip(fixture) });
const SOURCE = { repository: 'acme/demo' };

describe('Freigabe laesst sich nicht umgehen (M1)', () => {
  const askHosts = `api.services.hosts.list().catch(() => {});`;

  it('eine Dialog-Antwort nach dem Rollback erteilt nichts', async () => {
    const dialog = openDialog();
    const manager = makePluginManager(dir, dialog.services);
    await manager.loadAll();
    const broken = zip({ permissions: ['hosts'], register: `${askHosts} throw new Error('x');` });
    await expect(manager.installPackage(broken, { approval: 'grant' })).rejects.toThrow();
    await dialog.answer(true);
    expect(manager.permissionsFor('demo')).toEqual([]);

    await manager.installPackage(zip({ version: '3.0.0', permissions: ['hosts', 'exec'] }));
    expect(manager.list()[0]!.approved).toBe(false);
  });

  it.each(['uninstall', 'deny'] as const)('eine Dialog-Antwort nach %s erteilt nichts', async (action) => {
    const dialog = openDialog();
    const manager = await start({ permissions: ['hosts'], register: askHosts }, true, dialog.services);
    await manager[action]('demo');
    await dialog.answer(true);
    expect(manager.permissionsFor('demo')).toEqual([]);
    await manager.installPackage(zip({ version: '3.0.0', permissions: ['exec'] }));
    expect(manager.list()[0]!.approved).toBe(false);
  });

  it('Rechte eines nicht freigegebenen Plugins ersetzen keine Freigabe', async () => {
    const manager = await start({ permissions: ['hosts'] }, false);
    await manager.grantPermission('demo', 'hosts');
    await manager.revokePermission('demo', 'hosts');
    await manager.installPackage(zip({ permissions: ['hosts'] }));
    expect(manager.list()[0]!.approved).toBe(false);
    expect((await restart()).list()[0]!.approved).toBe(false);
  });

  it('migriert nur einmal und legt consent.json auch leer an', async () => {
    await start({}, false);
    expect(await read('consent.json')).toEqual({});
    await writeFile(join(dir, 'permissions.json'), '{"demo":["hosts"]}');
    expect((await restart()).list()[0]!.approved).toBe(false);
  });
});

describe('Gescheiterter Rollback (M2)', () => {
  it('setzt Rechte immer zurueck, meldet loadFailed und behaelt die Sicherung', async () => {
    const manager = await start({ permissions: ['hosts'], manifest: SOURCE });
    const routes = release({ permissions: ['hosts', 'exec'], register: `throw new Error('x');` });
    const installer = remote(manager, routes);
    const { ticket } = await installer.prepare({ kind: 'update', name: 'demo' });
    const unblock = blockRename((from, to) => from.endsWith('demo') && to.includes('.staged-'));
    await expect(installer.commit(ticket)).rejects.toMatchObject(failsWith('loadFailed'));
    expect(await read('consent.json')).toEqual({ demo: { requested: ['hosts'] } });
    expect(await runningVersion(manager)).toBeNull();
    unblock();

    const restarted = await restart();
    expect(await runningVersion(restarted)).toBe('1.0.0');
    expect(restarted.list()[0]).toMatchObject({ approved: true, version: '1.0.0' });
    expect(await leftovers()).toEqual([]);
  }, 20_000);

  it('ein neuer Versuch in derselben Sitzung raeumt zuerst auf', async () => {
    const manager = await start({});
    const unblock = blockRename((from, to) => from.endsWith('demo') && to.includes('.staged-'));
    await expect(manager.installPackage(zip({ register: `throw new Error('x');` }))).rejects.toThrow();
    unblock();
    await manager.installPackage(zip({ version: '3.0.0' }));
    expect(await runningVersion(await restart())).toBe('3.0.0');
    expect(await leftovers()).toEqual([]);
  }, 20_000);
});

describe('Absturz waehrend des Ladens (M3)', () => {
  /** Friert den Plattenzustand in dem Moment ein, in dem v2 geladen wird. */
  async function crashWhileLoading(before: PluginFixture | null, options = {}): Promise<void> {
    const frozen = `${dir}-frozen`;
    const register = `require('node:fs').cpSync(${JSON.stringify(dir)}, ${JSON.stringify(frozen)}, { recursive: true });`;
    const manager = before ? await start(before) : makePluginManager(dir);
    if (before) {
      await manager.grantPermission('demo', 'hosts');
      await manager.setOptions('demo', { autoApprovePermissions: true });
      await manager.storageSet('demo', 'key', 'alt');
      manager.setSafeStorageOverride(fakeSafeStorage());
      await manager.secretSet('demo', 'pw', 'geheim');
    } else {
      await manager.loadAll();
    }
    await manager.installPackage(zip({ permissions: ['exec'], register }), {
      approval: 'grant',
      repo: 'neu/demo',
      ...options,
    });
    await rm(dir, { recursive: true });
    await rename(frozen, dir);
  }

  it('stellt Version, Daten, Freigabe, Rechte, Optionen und Quelle wieder her', async () => {
    await crashWhileLoading({ permissions: ['hosts'], manifest: SOURCE });
    const manager = await restart();
    manager.setSafeStorageOverride(fakeSafeStorage());
    expect(manager.list()[0]).toMatchObject({
      version: '1.0.0',
      approved: true,
      permissions: ['hosts'],
      options: { autoApprovePermissions: true },
      repo: 'acme/demo',
    });
    expect(await runningVersion(manager)).toBe('1.0.0');
    expect(await manager.storageGet('demo', 'key')).toBe('alt');
    expect(await manager.secretGet('demo', 'pw')).toBe('geheim');
    expect(await leftovers()).toEqual([]);
  });

  it('entfernt eine abgestuerzte Neuinstallation', async () => {
    await crashWhileLoading(null);
    const manager = await restart();
    expect(manager.list()).toEqual([]);
    expect(existsSync(join(dir, 'demo'))).toBe(false);
    expect(await read('consent.json')).toEqual({});
    expect(await leftovers()).toEqual([]);
  });

  it('laesst eine abgeschlossene Installation in Ruhe, auch wenn die Sicherung gesperrt war', async () => {
    const manager = await start({});
    const unblock = blockRename((from) => /\.backup-[^.]+$/.test(from));
    await manager.installPackage(zip({}));
    unblock();
    expect(await runningVersion(await restart())).toBe('2.0.0');
    expect(await leftovers()).toEqual([]);
  }, 20_000);

  it('raeumt eine Sicherung aelterer App-Versionen (ohne Begleitdatei) weg, wenn das Plugin vorhanden ist', async () => {
    await seedPlugin(dir, {});
    await cp(join(dir, 'demo'), join(dir, '.backup-1'), { recursive: true });
    await seedPlugin(dir, { version: '2.0.0' });
    expect(await runningVersion(await restart())).toBe('2.0.0');
    expect(await leftovers()).toEqual([]);
  });

  it('bei mehreren Sicherungen gewinnt die neueste', async () => {
    for (const [index, version] of ['3.0.0', '1.0.0', '2.0.0'].entries()) {
      await seedPlugin(dir, { version });
      await rename(join(dir, 'demo'), join(dir, `.backup-${['b', 'c', 'a'][index]}`));
      await new Promise((done) => setTimeout(done, 20));
    }
    expect(await runningVersion(await restart())).toBe('2.0.0');
    expect(await leftovers()).toEqual([]);
  });

  it('Aufraeumen verhindert nie den App-Start', async () => {
    await seedPlugin(dir, {});
    await rename(join(dir, 'demo'), join(dir, '.backup-gut'));
    await writeFile(join(dir, '.backup-datei'), 'x');
    await writeFile(join(dir, '.backup-kaputt.json'), '{');
    const original = promises.lstat;
    vi.spyOn(promises, 'lstat').mockImplementation((async (path: string) => {
      if (String(path).endsWith('.backup-datei')) throw new Error('gesperrt');
      return original(path);
    }) as unknown as typeof promises.lstat);
    expect(await runningVersion(await restart())).toBe('1.0.0');

    vi.spyOn(promises, 'readdir').mockRejectedValueOnce(new Error('kaputt'));
    await expect(makePluginManager(dir).recoverInterruptedInstalls()).resolves.toBeUndefined();
  });
});

it('ein deinstalliertes Plugin kehrt nicht aus einer Sicherung zurueck (M4)', async () => {
  const manager = await start({});
  await cp(join(dir, 'demo'), join(dir, '.backup-rest'), { recursive: true });
  await manager.uninstall('demo');
  expect((await restart()).list()).toEqual([]);
  expect(await leftovers()).toEqual([]);
});

describe('Bindung an die Plugin-Instanz (M5)', () => {
  it('eine zurueckgerollte Version aendert weder Storage noch Secrets noch Rechte', async () => {
    const manager = await start({});
    manager.setSafeStorageOverride(fakeSafeStorage());
    await manager.storageSet('demo', 'k', 'alt');
    await manager.secretSet('demo', 's', 'alt');
    await manager.setOptions('demo', { autoApprovePermissions: true });
    const register = `${KEEP_API} api.secrets.delete('s').catch(() => {}); throw new Error('x');`;
    await expect(manager.installPackage(zip({ register }))).rejects.toThrow();

    const api = globals.__api!;
    for (const call of [
      () => api.storage.set('k', 'neu'),
      () => api.storage.get('k'),
      () => api.storage.delete('k'),
      () => api.storage.clear(),
      () => api.secrets.set('s', 'neu'),
      () => api.secrets.get('s'),
      () => api.secrets.list(),
      () => api.secrets.delete('s'),
      () => api.permissions.list(),
      () => api.services.hosts.list(),
    ]) {
      await expect(call()).rejects.toThrow();
    }
    expect(await manager.storageGet('demo', 'k')).toBe('alt');
    expect(await manager.secretGet('demo', 's')).toBe('alt');
    expect(manager.permissionsFor('demo')).toEqual([]);
  });

  it('auch die abgeloeste Version erreicht die Daten der neuen nicht mehr', async () => {
    const manager = await start({ register: KEEP_API });
    const old = globals.__api!;
    await manager.storageSet('demo', 'k', 'alt');
    await manager.installPackage(zip({}));
    await expect(old.storage.clear()).rejects.toThrow();
    expect(await manager.storageGet('demo', 'k')).toBe('alt');
  });

  it('stellt eine direkt veraenderte Secret-Datei wieder her', async () => {
    const manager = await start({});
    manager.setSafeStorageOverride(fakeSafeStorage());
    await manager.secretSet('demo', 's', 'alt');
    const file = JSON.stringify(join(dir, '.secrets', 'demo.json'));
    const register = `require('node:fs').writeFileSync(${file}, '{}'); throw new Error('x');`;
    await expect(manager.installPackage(zip({ register }))).rejects.toThrow();
    const fresh = await restart();
    fresh.setSafeStorageOverride(fakeSafeStorage());
    expect(await fresh.secretGet('demo', 's')).toBe('alt');
  });

  it('verliert bei gleichzeitigen Secret-Zugriffen nichts', async () => {
    const manager = await start({});
    manager.setSafeStorageOverride(fakeSafeStorage());
    const keys = Array.from({ length: 20 }, (_, index) => `s${index}`);
    await Promise.all(keys.map((key) => manager.secretSet('demo', key, key)));
    expect((await manager.secretList('demo')).sort()).toEqual([...keys].sort());
  });

  it('entfernt beim Austausch auch reine Ipc-Listener', async () => {
    const manager = await start({ register: `api.ipc.on('nur-hoeren', () => {});` });
    const request = { plugin: 'demo', channel: 'nur-hoeren', payload: null };
    expect((await manager.invokeIpc(request)).ok).toBe(true);
    await manager.installPackage(zip({}));
    expect((await manager.invokeIpc(request)).ok).toBe(false);
  });
});

it.each(['EPERM', 'EBUSY', 'EACCES'])('uebersteht voruebergehend gesperrte Ordner: %s (M6)', async (code) => {
  const manager = await start({});
  const original = promises.rename;
  const failures = new Map<string, number>();
  vi.spyOn(promises, 'rename').mockImplementation(async (from, to) => {
    const count = failures.get(String(from)) ?? 0;
    failures.set(String(from), count + 1);
    if (count < 2) throw Object.assign(new Error('gesperrt'), { code });
    return original(from, to);
  });
  await manager.installPackage(zip({}));
  expect(await runningVersion(manager)).toBe('2.0.0');
});

describe('Quellenwechsel (S1)', () => {
  it.each([
    ['andere Quelle', { repository: 'alt/demo' }],
    ['unbekannte Quelle', {}],
  ])('uebernimmt keine Rechte, aber Daten und Secrets: %s', async (_label, manifest) => {
    const manager = await start({ permissions: ['hosts', 'exec'], manifest });
    manager.setSafeStorageOverride(fakeSafeStorage());
    await manager.grantPermission('demo', 'exec');
    await manager.setOptions('demo', { autoApprovePermissions: true });
    await manager.storageSet('demo', 'k', 'daten');
    await manager.secretSet('demo', 's', 'geheim');

    const installer = remote(manager, release({ permissions: ['hosts', 'exec'] }));
    const preview = await installer.prepare({ kind: 'install', url: 'acme/demo' });
    expect(preview.addedPermissions).toEqual(['hosts', 'exec']);
    expect((await installer.commit(preview.ticket))[0]).toMatchObject({
      permissions: [],
      options: { autoApprovePermissions: false },
      approved: true,
    });
    expect(await manager.storageGet('demo', 'k')).toBe('daten');
    expect(await manager.secretGet('demo', 's')).toBe('geheim');
  });

  it('behaelt Rechte bei gleicher Quelle', async () => {
    const manager = await start({ permissions: ['hosts'], manifest: { repository: 'ACME/Demo' } });
    await manager.grantPermission('demo', 'hosts');
    const installer = remote(manager, release({ permissions: ['hosts'] }));
    const preview = await installer.prepare({ kind: 'install', url: 'acme/demo' });
    expect(preview.addedPermissions).toEqual([]);
    expect((await installer.commit(preview.ticket))[0]!.permissions).toEqual(['hosts']);
  });
});

describe('ES-Module (S2)', () => {
  it.each<[string, string, Record<string, unknown>, boolean]>([
    ['main .mjs', 'index.mjs', {}, false],
    ['type module', 'index.js', { type: 'module' }, false],
    ['type module mit .cjs', 'dist/index.cjs', { type: 'module' }, true],
    ['type commonjs', 'index.js', { type: 'commonjs' }, true],
  ])('%s', async (_label, main, extra, isValid) => {
    const manager = await start({ manifest: SOURCE });
    const code = `module.exports = { register(api) { api.ipc.handle('probe', async () => '2.0.0'); } };`;
    const fixture = { code: null, manifest: { main, ...extra }, files: { [main]: code } };
    const installer = remote(manager, release(fixture));
    const prepared = installer.prepare({ kind: 'update', name: 'demo' });
    if (!isValid) {
      await expect(prepared).rejects.toMatchObject(failsWith('invalidPackage'));
      await expect(manager.installPackage(zip(fixture))).rejects.toThrow(/CommonJS/);
      expect(await runningVersion(manager)).toBe('1.0.0');
      return;
    }
    await installer.commit((await prepared).ticket);
    expect(await runningVersion(manager)).toBe('2.0.0');
  });
});

describe('Stand zwischen Vorschau und Bestaetigung (S3)', () => {
  it('verwirft die Vorschau, wenn sich angefragte Rechte geaendert haben', async () => {
    const manager = await start({ permissions: ['hosts', 'exec'], manifest: SOURCE });
    const installer = remote(manager, release({ permissions: ['hosts', 'exec'] }));
    const { ticket } = await installer.prepare({ kind: 'update', name: 'demo' });
    await manager.installPackage(zip({ version: '1.0.0', permissions: ['hosts'], manifest: SOURCE }));
    await expect(installer.commit(ticket)).rejects.toMatchObject(failsWith('ticketExpired'));
  });

  it('verwirft die Vorschau, wenn sich die Freigabe geaendert hat', async () => {
    const manager = await start({ manifest: SOURCE });
    const installer = remote(manager, release({}));
    const { ticket } = await installer.prepare({ kind: 'update', name: 'demo' });
    await manager.deny('demo');
    await expect(installer.commit(ticket)).rejects.toMatchObject(failsWith('ticketExpired'));
  });

  it('prueft beim commit Name und Version des Pakets erneut', async () => {
    for (const change of [{ name: 'anderes' }, { version: '9.9.9' }]) {
      const manager = makePluginManager(dir);
      await manager.loadAll();
      const inspect = manager.inspectPackage.bind(manager);
      manager.inspectPackage = async (data) => ({ ...(await inspect(data)), ...change });
      const routes = releaseRoutes({ version: change.version ?? '2.0.0', zip: zip({}) });
      const installer = remote(manager, routes);
      const { ticket } = await installer.prepare({ kind: 'install', url: 'acme/demo' });
      await expect(installer.commit(ticket)).rejects.toMatchObject(failsWith('invalidPackage'));
    }
  });

  it.each([
    ['Quelle', { version: '1.0.0', manifest: { repository: 'neu/demo' } }, 'noSource'],
    ['Version', { version: '5.0.0', manifest: SOURCE }, 'notNewer'],
  ])('prueft nach dem Download erneut: %s', async (_label, replacement, code) => {
    const manager = await start({ manifest: SOURCE });
    const installer = remote(manager, release({}), () => manager.installPackage(zip(replacement)));
    await expect(installer.prepare({ kind: 'update', name: 'demo' })).rejects.toMatchObject(failsWith(code));
  });
});

describe('Sperre je Plugin-ID', () => {
  it('gilt auch zwischen Update, Link-Installation und commit', async () => {
    const manager = await start({ manifest: SOURCE });
    let gate: Promise<void> | undefined;
    const routes = { ...release({}), ...release({}, 'andere/demo') };
    const installer = remote(manager, routes, async () => gate);
    const { ticket } = await installer.prepare({ kind: 'update', name: 'demo' });

    let open: () => void = () => {};
    gate = new Promise((resolve) => (open = resolve));
    const update: Promise<PluginInstallPreview> = installer.prepare({ kind: 'update', name: 'demo' });
    await new Promise((done) => setTimeout(done, 20));
    await expect(installer.commit(ticket)).rejects.toMatchObject(failsWith('busy'));
    const held = gate;
    gate = undefined;
    await expect(installer.prepare({ kind: 'install', url: 'andere/demo' })).rejects.toMatchObject(failsWith('busy'));
    gate = held;
    open();
    expect((await update).version).toBe('2.0.0');
  });
});

it('unterlaeuft die Zustimmungspruefung nicht mit einem unlesbaren alten Manifest', async () => {
  const manager = await start({ permissions: ['hosts'] });
  await manager.grantPermission('demo', 'hosts');
  await writeFile(join(dir, 'demo', 'package.json'), '{kaputt');
  await manager.installPackage(zip({ permissions: ['hosts'] }));
  expect(manager.list()[0]).toMatchObject({ approved: false, permissions: [] });
});

it('aktualisiert kein Plugin, dessen Ordner anders heisst als seine ID (S4)', async () => {
  await seedPlugin(dir, { manifest: SOURCE });
  await rename(join(dir, 'demo'), join(dir, 'demo-main'));
  const manager = await restart();
  const installer = remote(manager, release({}));
  for (const request of [{ kind: 'update', name: 'demo' } as const, { kind: 'install', url: 'acme/demo' } as const]) {
    await expect(installer.prepare(request)).rejects.toMatchObject(failsWith('invalidPackage'));
  }
  expect(await leftovers()).toEqual([]);
});
