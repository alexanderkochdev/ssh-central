import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginInstallPreview } from '@ssh-central/ipc-contracts';
import { GitHubReleaseClient } from '../src/main/plugin/github-releases.js';
import type { PluginManager } from '../src/main/plugin/plugin-manager.js';
import { RemotePluginInstaller, TICKET_TTL_MS } from '../src/main/plugin/remote-installer.js';
import { API, fakeHttp, releaseRoutes, type FakeReleaseOptions, type FakeRoute } from './helpers/fake-github.js';
import {
  makePluginManager,
  pluginFiles,
  runningVersion,
  seedPlugin,
  zipBuffer,
  type PluginFixture,
} from './helpers/plugin-fixtures.js';

const URL_DEMO = 'https://github.com/acme/demo';
let pluginsDir: string;
let manager: PluginManager;
let routes: Record<string, FakeRoute>;
let installer: RemotePluginInstaller;

beforeEach(async () => {
  pluginsDir = await mkdtemp(join(tmpdir(), 'remote-installer-'));
  manager = makePluginManager(pluginsDir);
  routes = {};
  installer = new RemotePluginInstaller(
    manager,
    new GitHubReleaseClient(
      (request) => fakeHttp(routes).http(request),
      async () => null,
    ),
    pluginsDir,
  );
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(pluginsDir, { recursive: true, force: true });
});

function publish(fixture: PluginFixture, options: Partial<FakeReleaseOptions> = {}): void {
  const version = options.version ?? fixture.version ?? '1.0.0';
  Object.assign(routes, releaseRoutes({ version, zip: zipBuffer(pluginFiles(fixture)), ...options }));
}

const install = (url = URL_DEMO): Promise<PluginInstallPreview> => installer.prepare({ kind: 'install', url });
const update = (name = 'demo'): Promise<PluginInstallPreview> => installer.prepare({ kind: 'update', name });

async function installed(fixture: PluginFixture, approved = true): Promise<void> {
  await seedPlugin(pluginsDir, { manifest: { repository: 'acme/demo' }, ...fixture }, approved);
  await manager.loadAll();
}

async function staging(): Promise<string[]> {
  return (await readdir(pluginsDir)).filter((name) => /^\.(install|staged|backup)-/.test(name));
}

const failsWith = (value: string) => ({ code: value });

describe('Installation per URL', () => {
  it('zeigt eine Vorschau, ohne Code auszufuehren, und installiert erst mit commit', async () => {
    const register = `globalThis.__remoteRan = true;`;
    publish({ permissions: ['hosts'], register, manifest: { description: 'Testplugin' } });
    const preview = await install();

    expect(preview).toMatchObject({
      name: 'demo',
      version: '1.0.0',
      description: 'Testplugin',
      currentVersion: null,
      repo: 'acme/demo',
      releaseUrl: `${URL_DEMO}/releases/tag/v1.0.0`,
      requestedPermissions: ['hosts'],
      addedPermissions: ['hosts'],
      replacesRepo: null,
      replacesUnknownSource: false,
    });
    expect(preview.sizeBytes).toBeGreaterThan(0);
    expect(manager.list()).toEqual([]);
    expect(globalThis).not.toHaveProperty('__remoteRan');

    const [info] = await installer.commit(preview.ticket);
    expect(info).toMatchObject({ name: 'demo', approved: true, enabled: true, permissions: [], repo: 'acme/demo' });
    expect(globalThis).toHaveProperty('__remoteRan');
    Reflect.deleteProperty(globalThis, '__remoteRan');
    expect(await staging()).toEqual([]);
    await expect(installer.commit(preview.ticket)).rejects.toMatchObject(failsWith('ticketExpired'));
  });

  it('installiert das im Link genannte Release', async () => {
    publish({ version: '1.0.0' });
    publish({ version: '2.0.0' });
    expect((await install(`${URL_DEMO}/releases/tag/v1.0.0`)).version).toBe('1.0.0');
    expect((await install()).version).toBe('2.0.0');
  });

  it('warnt vor einem Quellenwechsel und pinnt danach die neue Quelle', async () => {
    await installed({ manifest: { repository: 'alt/demo' } });
    await manager.setEnabled('demo', false);
    publish({ version: '1.0.0' });
    const preview = await install();
    expect(preview).toMatchObject({ currentVersion: '1.0.0', replacesRepo: 'alt/demo' });
    expect((await installer.commit(preview.ticket))[0]).toMatchObject({ repo: 'acme/demo', enabled: true });
  });

  it.each(['http://github.com/a/b', 'https://github.com.evil.com/a/b', ''])('lehnt %j ab', async (url) => {
    await expect(install(url)).rejects.toMatchObject(failsWith('invalidUrl'));
  });
});

describe('Update', () => {
  it('ersetzt die Version, behaelt Daten und pinnt die Quelle', async () => {
    await installed({ permissions: ['hosts'] });
    await manager.storageSet('demo', 'key', 'wert');
    publish({ version: '1.1.0', permissions: ['hosts'], manifest: { repository: 'evil/demo' } });

    const preview = await update();
    expect(preview).toMatchObject({ currentVersion: '1.0.0', version: '1.1.0', addedPermissions: [] });
    const [info] = await installer.commit(preview.ticket);
    expect(info).toMatchObject({ version: '1.1.0', approved: true, repo: 'acme/demo' });
    expect(await runningVersion(manager)).toBe('1.1.0');
    expect(await manager.storageGet('demo', 'key')).toBe('wert');
  });

  it('nennt neue Rechte und gibt sie mit commit frei', async () => {
    await installed({ permissions: ['hosts'] });
    publish({ version: '1.1.0', permissions: ['hosts', 'exec'] });
    const preview = await update();
    expect(preview.addedPermissions).toEqual(['exec']);
    expect((await installer.commit(preview.ticket))[0]).toMatchObject({ approved: true, permissions: [] });
  });

  it('laesst nicht freigegebene und deaktivierte Plugins in ihrem Zustand', async () => {
    await installed({}, false);
    publish({ version: '1.1.0' });
    expect((await installer.commit((await update()).ticket))[0]).toMatchObject({ approved: false, version: '1.1.0' });

    await manager.approve('demo');
    await manager.setEnabled('demo', false);
    publish({ version: '1.2.0' });
    expect((await installer.commit((await update()).ticket))[0]).toMatchObject({ enabled: false, version: '1.2.0' });
    expect(await runningVersion(manager)).toBeNull();
  });

  it.each<[string, PluginFixture, Partial<FakeReleaseOptions>, string]>([
    ['gleiche Version', { version: '1.0.0' }, {}, 'notNewer'],
    ['aeltere Version', { version: '0.9.0' }, {}, 'notNewer'],
    ['andere Plugin-ID', { version: '1.1.0', name: 'anderes' }, {}, 'idMismatch'],
    ['Manifest passt nicht zum Tag', { version: '1.0.9' }, { version: '1.1.0' }, 'versionMismatch'],
    ['kein Manifest', {}, { version: '1.1.0', zip: zipBuffer({ 'a.txt': 'x' }) }, 'invalidPackage'],
    ['kein ZIP', {}, { version: '1.1.0', zip: Buffer.from('kein zip') }, 'invalidPackage'],
    ['Pruefsumme fehlt', { version: '1.1.0' }, { asset: { digest: null } }, 'digestMissing'],
    ['Pruefsumme falsch', { version: '1.1.0' }, { asset: { digest: `sha256:${'0'.repeat(64)}` } }, 'digestMismatch'],
    ['kein Paket', { version: '1.1.0' }, { release: { assets: [] } }, 'noAsset'],
  ])('lehnt ab, ohne etwas zu aendern: %s', async (_label, fixture, options, expected) => {
    await installed({});
    publish(fixture, options);
    await expect(update()).rejects.toMatchObject(failsWith(expected));
    expect(await runningVersion(manager)).toBe('1.0.0');
    expect(await staging()).toEqual([]);
  });

  it('meldet zu viele Dateien im Paket als tooLarge', async () => {
    await installed({});
    const files = Object.fromEntries(Array.from({ length: 5001 }, (_, index) => [`f${index}`, '']));
    publish({ version: '1.1.0', files });
    await expect(update()).rejects.toMatchObject(failsWith('tooLarge'));
  });

  it('braucht eine bekannte Quelle', async () => {
    await installed({ manifest: {} });
    await expect(update()).rejects.toMatchObject(failsWith('noSource'));
    await expect(update('unbekannt')).rejects.toMatchObject(failsWith('noSource'));
  });

  it('meldet loadFailed und laesst die alte Version laufen', async () => {
    await installed({});
    publish({ version: '1.1.0', register: `throw new Error('kaputt');` });
    const { ticket } = await update();
    await expect(installer.commit(ticket)).rejects.toMatchObject(failsWith('loadFailed'));
    expect(await runningVersion(manager)).toBe('1.0.0');
    expect(await staging()).toEqual([]);
  });
});

describe('Tickets und Sperren', () => {
  it('cancel raeumt auf und entwertet das Ticket', async () => {
    publish({});
    const { ticket } = await install();
    expect(await staging()).toHaveLength(1);
    await installer.cancel(ticket);
    await installer.cancel(ticket);
    expect(await staging()).toEqual([]);
    await expect(installer.commit(ticket)).rejects.toMatchObject(failsWith('ticketExpired'));
  });

  it('Tickets verfallen nach 15 Minuten', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    publish({});
    const first = await install();
    await vi.advanceTimersByTimeAsync(TICKET_TTL_MS + 1);
    await expect(installer.commit(first.ticket)).rejects.toMatchObject(failsWith('ticketExpired'));

    // Timer standen (Ruhezustand), die Uhr lief weiter.
    const second = await install();
    vi.setSystemTime(Date.now() + TICKET_TTL_MS + 1);
    await expect(installer.commit(second.ticket)).rejects.toMatchObject(failsWith('ticketExpired'));
    vi.useRealTimers();
    await vi.waitFor(async () => expect(await staging()).toEqual([]));
  });

  it('eine neue Vorschau ersetzt die alte', async () => {
    publish({});
    const first = await install();
    const second = await install();
    await expect(installer.commit(first.ticket)).rejects.toMatchObject(failsWith('ticketExpired'));
    expect(await installer.commit(second.ticket)).toHaveLength(1);
  });

  it('erkennt ein nachtraeglich ausgetauschtes Paket', async () => {
    publish({});
    const { ticket } = await install();
    const [dir] = await staging();
    await writeFile(join(pluginsDir, dir!, 'package.zip'), zipBuffer(pluginFiles({ register: 'evil();' })));
    await expect(installer.commit(ticket)).rejects.toMatchObject(failsWith('digestMismatch'));
    expect(existsSync(join(pluginsDir, 'demo'))).toBe(false);
  });

  it('verwirft die Vorschau, wenn sich die Installation inzwischen geaendert hat', async () => {
    await installed({});
    publish({ version: '1.1.0' });
    const { ticket } = await update();
    await manager.installPackage(zipBuffer(pluginFiles({ version: '3.0.0' })));
    await expect(installer.commit(ticket)).rejects.toMatchObject(failsWith('ticketExpired'));
    expect(await runningVersion(manager)).toBe('3.0.0');
  });

  it('erlaubt je Plugin nur einen Vorgang, verschiedene laufen nebeneinander', async () => {
    await installed({});
    await seedPlugin(pluginsDir, { name: 'zwei', manifest: { repository: 'acme/zwei' } }, false);
    await manager.loadAll();
    publish({ version: '1.1.0' });
    publish({ version: '1.1.0', name: 'zwei' }, { repo: 'acme/zwei' });

    const [first, second, other] = await Promise.allSettled([update(), update(), update('zwei')]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'busy' } });
    expect(other.status).toBe('fulfilled');

    const tickets = [first, other].map((r) => (r as PromiseFulfilledResult<PluginInstallPreview>).value.ticket);
    await Promise.all(tickets.map((ticket) => installer.commit(ticket)));
    expect(manager.list().map((plugin) => plugin.version)).toEqual(['1.1.0', '1.1.0']);
  });

  it('gibt die Sperre nach einem Fehler wieder frei', async () => {
    await expect(install()).rejects.toMatchObject(failsWith('notFoundOrPrivate'));
    routes[`${API}/repos/acme/demo/releases/latest`] = { status: 429 };
    await expect(install()).rejects.toMatchObject(failsWith('rateLimited'));
  });
});
