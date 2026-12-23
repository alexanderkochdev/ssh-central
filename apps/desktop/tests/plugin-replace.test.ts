import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginManager } from '../src/main/plugin/plugin-manager.js';
import {
  makePluginManager,
  runningVersion,
  seedPlugin,
  writePluginZip,
  type PluginFixture,
} from './helpers/plugin-fixtures.js';

/** Regressionstests fuer das Ersetzen einer bestehenden Installation (docs/design/plugin-updates.md, Teil A). */

let root: string;
let pluginsDir: string;
const probe = globalThis as { __replaceLog?: string[] };

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'plugin-replace-')));
  pluginsDir = join(root, 'plugins');
  await mkdir(pluginsDir, { recursive: true });
  probe.__replaceLog = [];
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  delete probe.__replaceLog;
});

async function startWith(fixture: PluginFixture, approved = true): Promise<PluginManager> {
  await seedPlugin(pluginsDir, fixture, approved);
  const manager = makePluginManager(pluginsDir);
  await manager.loadAll();
  return manager;
}

async function installZip(manager: PluginManager, fixture: PluginFixture): Promise<void> {
  await manager.installFromZip(await writePluginZip(root, fixture));
}

async function leftovers(): Promise<string[]> {
  return (await readdir(pluginsDir)).filter((name) => /^\.(install|staged|backup)-/.test(name));
}

function logCode(version: string): string {
  return `module.exports = {
    register(api) { globalThis.__replaceLog.push('register ${version}'); api.ipc.handle('probe', async () => '${version}'); },
    dispose() { globalThis.__replaceLog.push('dispose ${version}'); },
  };`;
}

describe('Ersetzen einer Installation: Fehlertabelle', () => {
  it('uebernimmt data/ der alten Installation und verwirft data/ aus dem ZIP', async () => {
    const manager = await startWith({});
    await manager.storageSet('demo', 'key', 'wichtig');

    await installZip(manager, {
      version: '2.0.0',
      files: { 'data/storage.json': '{"key":"fremd"}', 'data/extra.txt': 'fremd' },
    });

    expect(await makePluginManager(pluginsDir).storageGet('demo', 'key')).toBe('wichtig');
    expect(existsSync(join(pluginsDir, 'demo', 'data', 'extra.txt'))).toBe(false);
  });

  it('laedt nach dem Ersetzen den neuen Code (auch in Unterdateien)', async () => {
    const code = `const version = require('./lib/version'); module.exports = { register(api) { api.ipc.handle('probe', async () => version); } };`;
    const manager = await startWith({ code, files: { 'lib/version.js': `module.exports = 'alt';` } });
    expect(await runningVersion(manager)).toBe('alt');

    await installZip(manager, { version: '2.0.0', code, files: { 'lib/version.js': `module.exports = 'neu';` } });
    await manager.loadAll();

    expect(await runningVersion(manager)).toBe('neu');
  });

  it('laesst ein deaktiviertes Plugin deaktiviert', async () => {
    const manager = await startWith({});
    await manager.setEnabled('demo', false);

    await installZip(manager, { version: '2.0.0' });
    await manager.loadAll();

    expect(manager.list()[0]).toMatchObject({ version: '2.0.0', enabled: false });
    expect(await runningVersion(manager)).toBeNull();
  });

  it('beendet das laufende Plugin vor dem Austausch und laedt danach die neue Version', async () => {
    const manager = await startWith({ code: logCode('1.0.0') });
    await installZip(manager, { version: '2.0.0', code: logCode('2.0.0') });

    expect(probe.__replaceLog).toEqual(['register 1.0.0', 'dispose 1.0.0', 'register 2.0.0']);
    expect(await runningVersion(manager)).toBe('2.0.0');
  });

  it.each([
    ['register wirft', `module.exports = { register() { throw new Error('kaputt'); } };`],
    ['Modul wirft', `throw new Error('kaputt');`],
    ['register fehlt', `module.exports = {};`],
    ['main fehlt', null],
  ])('stellt die alte Version wieder her und meldet den Fehler: %s', async (_label, code) => {
    const manager = await startWith({ files: { 'alt.txt': 'alt' } });
    await manager.storageSet('demo', 'key', 'wichtig');

    await expect(installZip(manager, { version: '2.0.0', code })).rejects.toThrow(/nicht geladen/);

    expect(manager.list()).toHaveLength(1);
    expect(manager.list()[0]).toMatchObject({ version: '1.0.0', approved: true, enabled: true });
    expect(await runningVersion(manager)).toBe('1.0.0');
    expect(existsSync(join(pluginsDir, 'demo', 'alt.txt'))).toBe(true);
    expect(await manager.storageGet('demo', 'key')).toBe('wichtig');
    expect(await leftovers()).toEqual([]);
  });
});

describe('Ersetzen einer Installation: Randfaelle', () => {
  it('sichert auch Schreibzugriffe, die dispose() noch ausloest', async () => {
    const code = `let api; module.exports = { register(a) { api = a; }, dispose() { api.storage.set('last', 'gespeichert'); } };`;
    const manager = await startWith({ code });
    await installZip(manager, { version: '2.0.0' });

    expect(await manager.storageGet('demo', 'last')).toBe('gespeichert');
    expect(await readFile(join(pluginsDir, 'demo', 'data', 'storage.json'), 'utf8')).toContain('gespeichert');
  });

  it('verwirft Registrierungen und Storage-Zugriffe einer gescheiterten Version', async () => {
    const manager = await startWith({});
    await manager.storageSet('demo', 'key', 'alt');
    const register = `
      api.events.on(() => globalThis.__replaceLog.push('event'));
      api.storage.set('key', 'neu').catch(() => globalThis.__replaceLog.push('verworfen'));
      throw new Error('kaputt');`;
    await expect(installZip(manager, { version: '2.0.0', register })).rejects.toThrow(/nicht geladen/);

    manager.emit('ssh:event', {});
    expect(await manager.storageGet('demo', 'key')).toBe('alt');
    expect(probe.__replaceLog).toEqual(['verworfen']);
  });

  it('ignoriert spaete Registrierungen der abgeloesten Version', async () => {
    const register = `globalThis.__lateRegister = () => api.ipc.handle('probe', async () => 'zombie');`;
    const manager = await startWith({ register });
    const late = (globalThis as { __lateRegister?: () => void }).__lateRegister!;
    await installZip(manager, { version: '2.0.0' });
    late();
    delete (globalThis as { __lateRegister?: () => void }).__lateRegister;

    expect(await runningVersion(manager)).toBe('2.0.0');
  });

  it('beendet eine halb gestartete Version vor der Wiederherstellung', async () => {
    const manager = await startWith({ code: logCode('1.0.0') });
    const code = `module.exports = {
      register() { globalThis.__replaceLog.push('register 2.0.0'); throw new Error('kaputt'); },
      dispose() { globalThis.__replaceLog.push('dispose 2.0.0'); },
    };`;
    await expect(installZip(manager, { version: '2.0.0', code })).rejects.toThrow(/nicht geladen/);
    expect(probe.__replaceLog).toEqual([
      'register 1.0.0',
      'dispose 1.0.0',
      'register 2.0.0',
      'dispose 2.0.0',
      'register 1.0.0',
    ]);
  });

  it('findet verschobene Unterdateien (Pfad-Cache von Node)', async () => {
    const code = `const v = require('./lib'); module.exports = { register(api) { api.ipc.handle('probe', async () => v); } };`;
    const manager = await startWith({ code, files: { 'lib.js': `module.exports = 'datei';` } });
    await installZip(manager, { version: '2.0.0', code, files: { 'lib/index.js': `module.exports = 'ordner';` } });
    expect(await runningVersion(manager)).toBe('ordner');
  });

  it('leert den Cache auch bei verlinktem Plugin-Wurzelordner und laesst andere Plugins in Ruhe', async () => {
    const linkedRoot = join(root, 'verlinkt');
    try {
      await symlink(pluginsDir, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      return; // Plattform erlaubt keine Links.
    }
    await seedPlugin(pluginsDir, { name: 'demo-zwei', code: logCode('zwei') });
    await seedPlugin(pluginsDir, {});
    await writeFile(
      join(pluginsDir, 'consent.json'),
      JSON.stringify({ demo: { requested: [] }, 'demo-zwei': { requested: [] } }),
    );
    const manager = makePluginManager(linkedRoot);
    await manager.loadAll();
    const order = manager.list().map((plugin) => plugin.name);

    await installZip(manager, { version: '2.0.0' });

    expect(await runningVersion(manager)).toBe('2.0.0');
    expect(await runningVersion(manager, 'demo-zwei')).toBe('zwei');
    expect(probe.__replaceLog).toEqual(['register zwei']);
    expect(manager.list().map((plugin) => plugin.name)).toEqual(order);
  });

  it('laesst die alte Version laufen, wenn der Austausch selbst scheitert', async () => {
    const manager = await startWith({});
    const zipPath = await writePluginZip(root, { version: '2.0.0' });
    const { promises } = await import('node:fs');
    const original = promises.rename;
    promises.rename = async (from, to) => {
      if (String(from).includes('.staged-')) throw new Error('gesperrt');
      return original(from, to);
    };
    try {
      await expect(manager.installFromZip(zipPath)).rejects.toThrow('gesperrt');
    } finally {
      promises.rename = original;
    }
    expect(await runningVersion(manager)).toBe('1.0.0');
    expect(await leftovers()).toEqual([]);
  });

  it('ein kaputtes Plugin verhindert den Start der anderen nicht', async () => {
    await seedPlugin(pluginsDir, { name: 'kaputt', code: `throw new Error('x');` });
    await seedPlugin(pluginsDir, {});
    await writeFile(
      join(pluginsDir, 'consent.json'),
      JSON.stringify({ demo: { requested: [] }, kaputt: { requested: [] } }),
    );
    const manager = makePluginManager(pluginsDir);
    await manager.loadAll();
    expect(await runningVersion(manager)).toBe('1.0.0');
    expect(manager.list()).toHaveLength(2);
  });
});
