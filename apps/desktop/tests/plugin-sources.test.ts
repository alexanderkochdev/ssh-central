import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isValidPluginId } from '../src/main/plugin/plugin-id.js';
import { PluginSourceStore } from '../src/main/plugin/plugin-sources.js';
import { makePluginManager, seedPlugin, writePluginZip } from './helpers/plugin-fixtures.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plugin-sources-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('PluginSourceStore', () => {
  it('speichert, ersetzt und entfernt Quellen dauerhaft', async () => {
    const store = new PluginSourceStore(dir);
    await store.set('demo', 'acme/tools');
    expect(new PluginSourceStore(dir).get('demo')).toBe('acme/tools');
    await store.set('demo', null);
    expect(new PluginSourceStore(dir).get('demo')).toBeNull();
    expect(existsSync(join(dir, 'sources.json.tmp'))).toBe(false);
  });

  it.each(['kein json', 'null', '[]', '"text"'])('uebersteht kaputten Inhalt %j', async (content) => {
    await writeFile(join(dir, 'sources.json'), content);
    expect(new PluginSourceStore(dir).get('demo')).toBeNull();
  });

  it('uebernimmt nur gueltige Eintraege', async () => {
    await writeFile(
      join(dir, 'sources.json'),
      '{"demo":"acme/tools","../x":"acme/tools","b1":"https://evil.com/a/b","b2":5,"__proto__":"a/b"}',
    );
    const store = new PluginSourceStore(dir);
    expect(store.get('demo')).toBe('acme/tools');
    expect(['../x', 'b1', 'b2', '__proto__', 'constructor'].map((name) => store.get(name))).toEqual(
      Array(5).fill(null),
    );
    await expect(store.set('demo', 'kein-repo')).rejects.toThrow();
    await expect(store.set('../x', 'acme/tools')).rejects.toThrow();
  });
});

describe('Quelle im PluginManager', () => {
  it('reserviert Verwaltungsnamen als Plugin-ID', () => {
    expect(isValidPluginId('sources.json')).toBe(false);
    expect(isValidPluginId('constructor')).toBe(false);
  });

  it('nutzt repository aus dem Manifest, die gepinnte Quelle hat Vorrang', async () => {
    await seedPlugin(dir, { manifest: { repository: { url: 'git+https://github.com/acme/tools.git' } } });
    const manager = makePluginManager(dir);
    await manager.loadAll();
    expect(manager.list()[0]!.repo).toBe('acme/tools');

    await new PluginSourceStore(dir).set('demo', 'andere/quelle');
    const pinned = makePluginManager(dir);
    await pinned.loadAll();
    expect(pinned.list()[0]!.repo).toBe('andere/quelle');

    // Ein ZIP mit anderem `repository` aendert die gepinnte Quelle nicht.
    const manifest = { repository: 'evil/tools' };
    await pinned.installFromZip(await writePluginZip(dir, { version: '2.0.0', manifest }));
    expect(pinned.list()[0]).toMatchObject({ version: '2.0.0', repo: 'andere/quelle' });

    await pinned.uninstall('demo');
    expect(await readFile(join(dir, 'sources.json'), 'utf8')).toBe('{}');
  });

  it('meldet ohne Quelle null', async () => {
    await seedPlugin(dir, {});
    const manager = makePluginManager(dir);
    await manager.loadAll();
    expect(manager.list()[0]!.repo).toBeNull();
  });
});
