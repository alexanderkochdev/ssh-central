import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginLoadError, type PluginInstallOptions, type PluginManager } from '../src/main/plugin/plugin-manager.js';
import {
  makePluginManager,
  pluginFiles,
  runningVersion,
  seedPlugin,
  zipBuffer,
  type PluginFixture,
} from './helpers/plugin-fixtures.js';

let pluginsDir: string;

beforeEach(async () => {
  pluginsDir = await mkdtemp(join(tmpdir(), 'plugin-rights-'));
});
afterEach(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
});

async function start(fixture: PluginFixture, approved = true): Promise<PluginManager> {
  await seedPlugin(pluginsDir, fixture, approved);
  const manager = makePluginManager(pluginsDir);
  await manager.loadAll();
  return manager;
}

async function update(
  manager: PluginManager,
  fixture: PluginFixture,
  options: PluginInstallOptions = {},
): Promise<ReturnType<PluginManager['list']>[number]> {
  await manager.installPackage(zipBuffer(pluginFiles({ version: '2.0.0', ...fixture })), options);
  return manager.list()[0]!;
}

describe('Freigabe und Rechte beim Update', () => {
  it.each([
    ['gleiche Rechte', ['hosts', 'exec'], 'keep', true],
    ['weniger Rechte', ['hosts'], 'keep', true],
    ['mehr Rechte ohne Zustimmung', ['hosts', 'exec', 'sftp'], 'keep', false],
    ['mehr Rechte mit Zustimmung', ['hosts', 'exec', 'sftp'], 'extend', true],
  ] as const)('%s', async (_label, permissions, approval, approved) => {
    const manager = await start({ permissions: ['hosts', 'exec'] });
    const info = await update(manager, { permissions: [...permissions] }, { approval });
    expect(info).toMatchObject({ version: '2.0.0', approved });
    expect(await runningVersion(manager)).toBe(approved ? '2.0.0' : null);

    const restarted = makePluginManager(pluginsDir);
    await restarted.loadAll();
    expect(restarted.list()[0]!.approved).toBe(approved);
  });

  it('gibt ein nicht freigegebenes Plugin auch mit extend nicht frei', async () => {
    const manager = await start({ permissions: ['hosts'] }, false);
    expect((await update(manager, { permissions: ['hosts'] }, { approval: 'extend' })).approved).toBe(false);
    expect(await runningVersion(manager)).toBeNull();
  });

  it('laesst eine veraltete Zustimmung nicht wieder aufleben', async () => {
    const manager = await start({ permissions: ['hosts'] });
    await manager.grantPermission('demo', 'hosts');
    expect((await update(manager, { permissions: ['hosts', 'exec'] })).approved).toBe(false);
    expect((await update(manager, { version: '3.0.0', permissions: ['hosts'] })).approved).toBe(false);

    const restarted = makePluginManager(pluginsDir);
    await restarted.loadAll();
    expect(restarted.list()[0]!.approved).toBe(false);
  });

  it('entzieht erteilte Rechte, die die neue Version nicht mehr anfragt', async () => {
    const manager = await start({ permissions: ['hosts', 'exec'] });
    await manager.grantPermission('demo', 'hosts');
    await manager.grantPermission('demo', 'exec');
    expect((await update(manager, { permissions: ['hosts'] })).permissions).toEqual(['hosts']);
    const stored = JSON.parse(await readFile(join(pluginsDir, 'permissions.json'), 'utf8'));
    expect(stored.demo).toEqual(['hosts']);
  });

  it('stellt nach einem Ladefehler auch Freigabe, Rechte und Quelle wieder her', async () => {
    const manager = await start({ permissions: ['hosts', 'exec'], manifest: { repository: 'acme/demo' } });
    await manager.grantPermission('demo', 'exec');
    const broken = { permissions: ['hosts'], register: `throw new Error('kaputt');` };
    await expect(update(manager, broken, { approval: 'grant', repo: 'evil/demo' })).rejects.toThrow(PluginLoadError);

    expect(manager.list()[0]).toMatchObject({
      version: '1.0.0',
      approved: true,
      permissions: ['exec'],
      repo: 'acme/demo',
    });
    expect(await runningVersion(manager)).toBe('1.0.0');
  });

  it('entfernt eine gescheiterte Neuinstallation samt Freigabe', async () => {
    const manager = makePluginManager(pluginsDir);
    const options = { approval: 'grant', repo: 'acme/demo' } as const;
    await expect(update(manager, { code: `throw new Error('x');` }, options)).rejects.toThrow(PluginLoadError);
    expect(manager.list()).toEqual([]);
    expect(existsSync(join(pluginsDir, 'demo'))).toBe(false);
    for (const file of ['consent.json', 'sources.json']) {
      expect(await readFile(join(pluginsDir, file), 'utf8')).toBe('{}');
    }
  });

  it('bricht ohne Aenderung ab, wenn die letzte Pruefung scheitert', async () => {
    const manager = await start({});
    const verify = (): never => {
      throw new Error('veraltet');
    };
    await expect(update(manager, {}, { verify })).rejects.toThrow('veraltet');
    expect(await runningVersion(manager)).toBe('1.0.0');
  });
});

describe('Aufraeumen nach einem Absturz', () => {
  const recover = async (): Promise<PluginManager> => {
    const manager = makePluginManager(pluginsDir);
    await manager.recoverInterruptedInstalls();
    await manager.loadAll();
    return manager;
  };
  const leftovers = async (): Promise<string[]> => (await readdir(pluginsDir)).filter((name) => name.startsWith('.'));

  it('holt die Sicherung zurueck, wenn das Plugin fehlt', async () => {
    await seedPlugin(pluginsDir, { files: { 'data/storage.json': '{"key":"wert"}' } });
    await rename(join(pluginsDir, 'demo'), join(pluginsDir, '.backup-1'));
    await mkdir(join(pluginsDir, '.staged-1'));
    await mkdir(join(pluginsDir, '.install-1'));

    const manager = await recover();
    expect(await runningVersion(manager)).toBe('1.0.0');
    expect(await manager.storageGet('demo', 'key')).toBe('wert');
    expect(await leftovers()).toEqual([]);
  });

  it('eine unfertige Sicherung ersetzt auch ein vorhandenes Plugin', async () => {
    await seedPlugin(pluginsDir, { version: '1.0.0' });
    await cp(join(pluginsDir, 'demo'), join(pluginsDir, '.backup-1'), { recursive: true });
    const rights = { consent: [], permissions: null, options: null, repo: null, secrets: null };
    await writeFile(join(pluginsDir, '.backup-1.json'), JSON.stringify({ name: 'demo', hadPrevious: true, rights }));
    await seedPlugin(pluginsDir, { version: '2.0.0' });
    expect(await runningVersion(await recover())).toBe('1.0.0');
    expect(await leftovers()).toEqual([]);
  });

  it('laesst eine Sicherung ohne lesbares Manifest und fremde Dateien liegen', async () => {
    await mkdir(join(pluginsDir, '.backup-1'));
    await mkdir(join(pluginsDir, '.secrets'));
    await writeFile(join(pluginsDir, '.backup-1', 'rest.txt'), 'x');
    await recover();
    expect((await leftovers()).sort()).toEqual(['.backup-1', '.secrets']);
  });

  it('kommt ohne Plugin-Ordner zurecht', async () => {
    await rm(pluginsDir, { recursive: true });
    expect((await recover()).list()).toEqual([]);
  });
});
