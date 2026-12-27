import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));

import { KdbxVault } from '@ssh-central/vault';
import { PASSWORD, copyVault, readJson, removeDevices, startDevice, type Device } from './helpers/device.js';
import type { ResolvedHostInput } from '../src/main/services/host-store.js';
import { CHEAP_VAULT } from './helpers/cheap-kdf.js';

let device: Device;

beforeEach(async () => {
  device = await startDevice();
  await device.vault.create('default', PASSWORD);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await removeDevices();
});

function input(overrides: Partial<ResolvedHostInput> = {}): ResolvedHostInput {
  return {
    name: 'Web',
    host: '1.2.3.4',
    port: 22,
    username: 'root',
    authMethod: 'password',
    tags: ['prod'],
    secrets: {},
    ...overrides,
  };
}

describe('HostStore', () => {
  it('zweites Geraet: nur die .kdbx kopiert -> Hosts sind nach dem ersten Entsperren da', async () => {
    const passwordRef = await device.vault.createEntry({ title: 'pw', password: 'geheim' });
    const host = await device.hosts.upsert(
      input({
        secrets: { passwordRef },
        notes: 'Notiz',
        sftpBookmarks: [{ slug: 'w', label: 'Web', description: '', path: '/var/www' }],
      }),
    );
    await device.hosts.setFingerprint(host.id, 'SHA256:abc');

    const second = await startDevice();
    await copyVault(device, second);
    await second.unlock();

    expect(second.hosts.list()).toEqual([
      expect.objectContaining({
        id: host.id,
        name: 'Web',
        secrets: { passwordRef },
        notes: 'Notiz',
        fingerprint: 'SHA256:abc',
        sftpBookmarks: [{ slug: 'w', label: 'Web', description: '', path: '/var/www' }],
      }),
    ]);
    expect(second.vault.underlying.getSecret(passwordRef, 'password')).toBe('geheim');
  });

  it('erstellt, aktualisiert und entfernt einen Host (id und createdAt bleiben stabil)', async () => {
    const created = await device.hosts.upsert(input({ name: 'Alt', notes: 'weg damit' }));
    expect(created.createdAt).toBeGreaterThan(0);
    const updated = await device.hosts.upsert(input({ id: created.id, name: 'Neu', notes: undefined }));

    expect(updated).toMatchObject({ id: created.id, createdAt: created.createdAt, name: 'Neu' });
    expect(device.hosts.list()).toHaveLength(1);
    expect(device.hosts.getById(created.id)?.notes).toBeUndefined();

    await device.hosts.remove({ id: created.id });
    expect(device.hosts.list()).toEqual([]);
    await device.hosts.remove({ id: 'gibt-es-nicht' });
    await expect(device.hosts.upsert(input({ id: created.id }))).rejects.toThrow('Host nicht gefunden.');
  });

  it('setFingerprint speichert nur beim ersten Mal (TOFU), unbekannte IDs sind ein No-Op', async () => {
    const { id } = await device.hosts.upsert(input());
    await device.hosts.setFingerprint(id, 'SHA256:first');
    await device.hosts.setFingerprint(id, 'SHA256:second');
    await device.hosts.setFingerprint('gibt-es-nicht', 'SHA256:x');
    expect(device.hosts.getById(id)?.fingerprint).toBe('SHA256:first');
  });

  it('Fingerprint gehoert zu Adresse und Port: nur deren Aenderung oder ein Reset verwirft ihn', async () => {
    const { id } = await device.hosts.upsert(input());
    await device.hosts.setFingerprint(id, 'SHA256:alt');
    await device.hosts.upsert(input({ id, name: 'Neu', username: 'deploy', fingerprint: 'SHA256:fremd' }));
    expect(device.hosts.getById(id)?.fingerprint).toBe('SHA256:alt');

    await device.hosts.upsert(input({ id, port: 2222, fingerprint: 'SHA256:alt' }));
    const restarted = await device.restart();
    await restarted.unlock();
    expect(restarted.hosts.getById(id)).toMatchObject({ port: 2222, fingerprint: undefined });

    await restarted.hosts.setFingerprint(id, 'SHA256:neu');
    await restarted.hosts.upsert(input({ id, port: 2222 }), true);
    expect(restarted.hosts.getById(id)?.fingerprint).toBeUndefined();
  });

  it('lastSftpDir bleibt lokal: kein Schreibvorgang im Tresor, ueberlebt den Neustart, reist nicht mit', async () => {
    const { id } = await device.hosts.upsert(input());
    const before = await readFile(device.path('vaults/default.kdbx'));
    await device.hosts.persistLastSftpDir(id, '/var/www');
    await device.hosts.persistLastSftpDir(id, '');
    await device.hosts.persistLastSftpDir('gibt-es-nicht', '/x');
    expect((await readFile(device.path('vaults/default.kdbx'))).equals(before)).toBe(true);
    expect(await readJson(device.path('host-local-state.json'))).toEqual({ [id]: { lastSftpDir: '/var/www' } });

    // Auch ein spaeteres Speichern des Hosts traegt das Verzeichnis nicht in den Tresor.
    await device.hosts.upsert(input({ id, name: 'Neu' }));
    const restarted = await device.restart();
    await restarted.unlock();
    expect(restarted.hosts.getById(id)?.lastSftpDir).toBe('/var/www');

    const second = await startDevice();
    await copyVault(restarted, second);
    await second.unlock();
    expect(second.hosts.getById(id)).toMatchObject({ name: 'Neu', lastSftpDir: undefined });

    await restarted.hosts.remove({ id });
    expect(await readJson(restarted.path('host-local-state.json'))).toEqual({});
  });

  it('gesperrt: keine Hosts, keine Aenderungen; nach dem Entsperren wieder da', async () => {
    const { id } = await device.hosts.upsert(input());
    device.vault.lock();
    expect(device.hosts.list()).toEqual([]);
    expect(device.hosts.getById(id)).toBeUndefined();
    await expect(device.hosts.upsert(input())).rejects.toThrow(/entsperrt/);
    await expect(device.hosts.remove({ id })).rejects.toThrow(/entsperrt/);
    await device.unlock();
    expect(device.hosts.list().map((host) => host.id)).toEqual([id]);
  });

  it('Wechsel der Datenbank: jede zeigt nur ihre eigenen Hosts', async () => {
    await device.hosts.upsert(input({ name: 'in default' }));
    await device.vault.create('second', PASSWORD);
    expect(device.hosts.list()).toEqual([]);
    await device.hosts.upsert(input({ name: 'in second' }));

    await device.vault.switchVault('default');
    expect(device.hosts.list()).toEqual([]);
    await device.unlock();
    expect(device.hosts.list().map((host) => host.name)).toEqual(['in default']);
  });

  it('Hosts tauchen nie als Passwort auf und sind ueber die Eintrags-API nicht erreichbar', async () => {
    const { id } = await device.hosts.upsert(input());
    const entryId = Buffer.from(id.replaceAll('-', ''), 'hex').toString('base64');
    expect(device.vault.underlying.knowsEntry(entryId)).toBe(true);
    expect(device.vault.listEntries()).toEqual([]);
    expect(device.vault.getEntryPassword(entryId)).toBeUndefined();
    await expect(device.vault.updateEntry(entryId, { title: 'x' })).rejects.toThrow('Eintrag nicht gefunden.');
    await expect(device.vault.deleteEntry(entryId)).rejects.toThrow('Eintrag nicht gefunden.');
    expect(device.hosts.list()).toHaveLength(1);
  });

  it('ein unbrauchbarer Eintrag verdeckt die anderen nicht und wird nicht zerstoert', async () => {
    const good = await device.hosts.upsert(input({ name: 'gut' }));
    const broken = { id: 'kaputt', title: 'kaputt', data: { id: 'kaputt', port: 'zweiundzwanzig' } };
    await device.vault.underlying.saveHosts(() => [broken]);
    await device.hosts.upsert(input({ id: good.id, name: 'gut 2' }));

    const restarted = await device.restart();
    await restarted.unlock();
    expect(restarted.hosts.list().map((host) => host.name)).toEqual(['gut 2']);
    expect(restarted.vault.underlying.listHosts()).toContainEqual(broken);
  });

  it('zwei Geraete gleichzeitig: Hosts beider Seiten bleiben, geloeschte bleiben geloescht', async () => {
    const x = await device.hosts.upsert(input({ name: 'X' }));
    const y = await device.hosts.upsert(input({ name: 'Y' }));
    const second = new KdbxVault(device.path('vaults/default.kdbx'), CHEAP_VAULT);
    await second.unlock(PASSWORD);

    // Das zweite Geraet loescht X und legt Z an, waehrend dieses hier noch den alten Stand hat.
    await second.deleteHost(x.id);
    await second.saveHosts((current) => {
      const data = { ...current[0]!.data, id: 'z', name: 'Z' };
      return [{ id: 'z', title: 'Z', data }];
    });
    await device.hosts.upsert(input({ id: y.id, name: 'Y2' }));

    expect(
      device.hosts
        .list()
        .map((host) => host.name)
        .sort(),
    ).toEqual(['Y2', 'Z']);
  });

  it('Fingerprint nachtragen ueberschreibt keine juengere Aenderung eines anderen Geraets', async () => {
    const { id } = await device.hosts.upsert(input({ name: 'alt' }));
    const second = new KdbxVault(device.path('vaults/default.kdbx'), CHEAP_VAULT);
    await second.unlock(PASSWORD);
    await second.saveHosts((current) => [{ id, title: 'neu', data: { ...current[0]!.data, name: 'neu' } }]);

    await device.hosts.setFingerprint(id, 'SHA256:abc');
    expect(device.hosts.getById(id)).toMatchObject({ name: 'neu', fingerprint: 'SHA256:abc' });
  });
});
