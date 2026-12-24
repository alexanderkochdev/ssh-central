import { afterEach, describe, expect, it, vi } from 'vitest';
import { access, readFile, rm, writeFile } from 'node:fs/promises';

const fsMock = vi.hoisted(() => ({ failRenameTo: undefined as string | undefined, renames: [] as string[] }));
vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
// Echtes Dateisystem; nur das Umbenennen auf ein bestimmtes Ziel laesst sich scheitern lassen.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const rename = async (from: string, to: string): Promise<void> => {
    if (fsMock.failRenameTo && to.endsWith(fsMock.failRenameTo)) {
      throw Object.assign(new Error('Platte voll'), { code: 'ENOSPC' });
    }
    fsMock.renames.push(to);
    await actual.promises.rename(from, to);
  };
  return { ...actual, promises: { ...actual.promises, rename } };
});

import { KdbxVault } from '@ssh-central/vault';
import {
  PASSWORD,
  copyVault,
  legacyHost,
  readJson,
  removeDevices,
  startDevice,
  writeLegacy,
  type Device,
} from './helpers/device.js';
import { OLD_VAULT } from './helpers/cheap-kdf.js';

afterEach(async () => {
  vi.restoreAllMocks();
  fsMock.failRenameTo = undefined;
  fsMock.renames.length = 0;
  await removeDevices();
});

function names(device: Device): string[] {
  return device.hosts
    .list()
    .map((host) => host.name)
    .sort();
}

/** Geraet wie nach dem Update: Tresor(e) mit je einem Passwort, hosts.json schreibt der Test. */
async function oldInstallation(...vaults: string[]): Promise<{ device: Device; refs: Record<string, string> }> {
  const device = await startDevice();
  const refs: Record<string, string> = {};
  for (const name of vaults) {
    await device.vault.create(name, PASSWORD);
    refs[name] = await device.vault.createEntry({ title: 'pw', password: name });
  }
  await device.vault.switchVault(vaults[0]!);
  return { device, refs };
}

describe('Uebernahme der hosts.json in den Tresor', () => {
  it('alter Tresor: erst Hosts, dann KDF verstaerken; danach schreibt kein Unlock mehr', async () => {
    const old = await startDevice(undefined, OLD_VAULT);
    await old.vault.create('default', PASSWORD);
    const ref = await old.vault.createEntry({ title: 'pw', password: 'geheim' });
    await writeLegacy(old, [legacyHost({ name: 'Web', secrets: { passwordRef: ref } })]);
    old.vault.lock();

    const updated = await startDevice(old.dir);
    const save = vi.spyOn(KdbxVault.prototype as unknown as { replaceFile: () => Promise<void> }, 'replaceFile');
    await updated.unlock();
    expect(await updated.vault.strengthenKdf()).toBe('strengthened');
    expect(save).toHaveBeenCalledTimes(2);
    expect(names(updated)).toEqual(['Web']);
    expect(updated.vault.getEntryPassword(ref)).toBe('geheim');

    const restarted = await updated.restart();
    await restarted.unlock();
    expect(await restarted.vault.strengthenKdf()).toBe('unchanged');
    expect(save).toHaveBeenCalledTimes(2);
    expect(names(restarted)).toEqual(['Web']);
  });

  it('uebernimmt alle Hosts in EINEM Speichervorgang, sichert die Datei und leert sie', async () => {
    const { device, refs } = await oldInstallation('default');
    const legacy = [
      legacyHost({ secrets: { passwordRef: refs.default }, fingerprint: 'SHA256:x', lastSftpDir: '/srv' }),
      legacyHost({ authMethod: 'key', secrets: { keyRef: 'nicht-mehr-da' } }),
      legacyHost(),
    ];
    await writeLegacy(device, legacy);
    const save = vi.spyOn(KdbxVault.prototype as unknown as { replaceFile: () => Promise<void> }, 'replaceFile');
    await device.unlock();

    expect(save).toHaveBeenCalledTimes(1);
    expect(device.hosts.list()).toEqual(legacy.map((host) => expect.objectContaining(host)));
    expect(await readJson(device.path('hosts.json'))).toEqual([]);
    expect(await readJson(device.path('hosts.json.backup'))).toEqual(legacy);
    expect(await readJson(device.path('host-local-state.json'))).toEqual({ [legacy[0]!.id]: { lastSftpDir: '/srv' } });

    // Zweiter Unlock: nichts mehr zu tun, also auch kein Schreibvorgang.
    const restarted = await device.restart();
    save.mockClear();
    await restarted.unlock();
    expect(save).not.toHaveBeenCalled();
    expect(names(restarted)).toEqual(legacy.map((host) => host.name).sort());

    // Und das zweite Geraet sieht sie allein durch die .kdbx.
    const second = await startDevice();
    await copyVault(restarted, second);
    await second.unlock();
    expect(names(second)).toEqual(names(restarted));
  });

  it('mehrere Tresore: jeder uebernimmt seine Hosts, nicht zuordenbare bleiben sichtbar und nutzbar', async () => {
    const { device, refs } = await oldInstallation('default', 'kunde');
    const own = legacyHost({ name: 'own', secrets: { passwordRef: refs.default } });
    const foreign = legacyHost({ name: 'foreign', secrets: { passwordRef: refs.kunde } });
    const dangling = legacyHost({ name: 'dangling', secrets: { keyRef: 'AAAAAAAAAAAAAAAAAAAAAQ==' } });
    await writeLegacy(device, [own, foreign, dangling]);
    await device.unlock();

    expect(names(device)).toEqual(['dangling', 'foreign', 'own']);
    expect(await readJson(device.path('hosts.json'))).toEqual([foreign, dangling]);

    // Nicht zugeordneter Host: bearbeiten, Fingerprint und Loeschen wirken in hosts.json.
    await device.hosts.setFingerprint(dangling.id, 'SHA256:d');
    await device.hosts.upsert({ ...dangling, name: 'dangling 2' });
    expect(await readJson(device.path('hosts.json'))).toEqual([
      foreign,
      expect.objectContaining({ id: dangling.id, name: 'dangling 2', fingerprint: 'SHA256:d' }),
    ]);

    await device.vault.switchVault('kunde');
    await device.unlock();
    expect(names(device)).toEqual(['dangling 2', 'foreign']);
    await device.hosts.remove({ id: dangling.id });
    expect(await readJson(device.path('hosts.json'))).toEqual([]);
    // Die Sicherung zeigt weiterhin den urspruenglichen Stand.
    expect(await readJson(device.path('hosts.json.backup'))).toEqual([own, foreign, dangling]);
  });

  it('bekommt ein nicht zugeordneter Host ein Passwort aus diesem Tresor, zieht er um', async () => {
    const { device, refs } = await oldInstallation('default', 'kunde');
    const dangling = legacyHost({ secrets: { passwordRef: 'AAAAAAAAAAAAAAAAAAAAAQ==' } });
    await writeLegacy(device, [dangling]);
    await device.unlock();
    await device.hosts.upsert({ ...dangling, secrets: { passwordRef: refs.default } });
    const restarted = await device.restart();
    await restarted.unlock();
    expect(restarted.vault.underlying.listHosts().map((record) => record.id)).toEqual([dangling.id]);
    expect(await readJson(device.path('hosts.json'))).toEqual([]);
  });

  it('ein geloeschtes Passwort (Papierkorb) ordnet den Host trotzdem seinem Tresor zu', async () => {
    const { device, refs } = await oldInstallation('default', 'kunde');
    await device.unlock();
    await device.vault.deleteEntry(refs.default!);
    await writeLegacy(device, [legacyHost({ name: 'own', secrets: { passwordRef: refs.default } })]);
    await device.hosts.importLegacyHosts();
    expect(await readJson(device.path('hosts.json'))).toEqual([]);
    expect(names(device)).toEqual(['own']);
  });

  it('gleiche ID in Tresor und hosts.json: der neuere updatedAt gewinnt', async () => {
    const { device } = await oldInstallation('default');
    const older = legacyHost({ name: 'A alt', updatedAt: 1_000 });
    const newer = legacyHost({ name: 'B neu', updatedAt: 9_000 });
    await writeLegacy(device, [older, newer]);
    await device.unlock();
    await writeLegacy(device, [
      { ...older, name: 'A neu', updatedAt: 5_000 },
      { ...newer, name: 'B alt', updatedAt: 5_000 },
    ]);
    await device.hosts.importLegacyHosts();
    expect(names(device)).toEqual(['A neu', 'B neu']);
    expect(await readJson(device.path('hosts.json'))).toEqual([]);
  });

  it('auf dem anderen Geraet geloescht: eine alte hosts.json-Kopie bringt den Host nicht zurueck', async () => {
    const { device } = await oldInstallation('default');
    const host = legacyHost();
    await writeLegacy(device, [host]);
    await device.unlock();
    await device.hosts.remove({ id: host.id });

    const second = await startDevice();
    await copyVault(device, second);
    await writeLegacy(second, [host]);
    await second.unlock();
    expect(second.hosts.list()).toEqual([]);
    expect(await readJson(second.path('hosts.json.backup'))).toEqual([host]);
  });

  it('beide Geraete uebernehmen dieselben Hosts unabhaengig: keine Duplikate', async () => {
    const { device } = await oldInstallation('default');
    const host = legacyHost();
    const second = await startDevice();
    await copyVault(device, second);
    await writeLegacy(device, [host]);
    await writeLegacy(second, [host, legacyHost({ name: 'nur B' })]);
    await device.unlock();
    await second.unlock();

    await copyVault(device, second);
    await second.vault.createEntry({ title: 'loest den Merge aus' });
    expect(names(second)).toEqual([host.name, 'nur B'].sort());
    expect(second.vault.underlying.listHosts()).toHaveLength(2);
  });
});

describe('Uebernahme: Fehler und Abbrueche', () => {
  it('Tresor nicht speicherbar: Entsperren klappt, Hosts bleiben sichtbar und in hosts.json', async () => {
    const { device } = await oldInstallation('default');
    const host = legacyHost({ name: 'geheimer-kundenname' });
    await writeLegacy(device, [host]);
    vi.spyOn(
      KdbxVault.prototype as unknown as { replaceFile: () => Promise<void> },
      'replaceFile',
    ).mockRejectedValueOnce(new Error('Platte voll'));
    await device.unlock();

    expect(names(device)).toEqual(['geheimer-kundenname']);
    expect(device.vault.underlying.listHosts()).toEqual([]);
    expect(await readJson(device.path('hosts.json'))).toEqual([host]);
    await expect(access(device.path('hosts.json.backup'))).rejects.toThrow();
    const logged = device.log.error.mock.calls.flat().join(' ');
    expect(logged).toContain('Platte voll');
    expect(logged).not.toContain('geheimer-kundenname');

    const restarted = await device.restart();
    await restarted.unlock();
    expect(await readJson(device.path('hosts.json'))).toEqual([]);
    expect(names(restarted)).toEqual(['geheimer-kundenname']);
  });

  it('Abbruch nach dem Tresor, vor dem Kuerzen der hosts.json: nichts doppelt, naechster Start raeumt auf', async () => {
    const { device } = await oldInstallation('default');
    const host = legacyHost();
    await writeLegacy(device, [host]);
    fsMock.failRenameTo = 'hosts.json';
    await device.unlock();
    expect(await readJson(device.path('hosts.json'))).toEqual([host]);
    expect(await readJson(device.path('hosts.json.backup'))).toEqual([host]);
    expect(names(device)).toEqual([host.name]);

    fsMock.failRenameTo = undefined;
    const restarted = await device.restart();
    await restarted.unlock();
    expect(await readJson(device.path('hosts.json'))).toEqual([]);
    expect(names(restarted)).toEqual([host.name]);
  });

  it('Abbruch vor der Sicherung: der naechste Start holt Sicherung und Kuerzen nach', async () => {
    const { device } = await oldInstallation('default');
    const host = legacyHost();
    await writeLegacy(device, [host]);
    await device.unlock();
    // Stand direkt nach dem Speichern des Tresors wiederherstellen.
    await writeLegacy(device, [host]);
    await rm(device.path('hosts.json.backup'));

    const restarted = await device.restart();
    await restarted.unlock();
    expect(await readJson(device.path('hosts.json.backup'))).toEqual([host]);
    expect(await readJson(device.path('hosts.json'))).toEqual([]);
    expect(names(restarted)).toEqual([host.name]);
  });

  it('unlesbare hosts.json wird nie ueberschrieben, neue Hosts landen im Tresor', async () => {
    const { device } = await oldInstallation('default');
    const content = '[{"id":"abc","name":"halb geschr';
    await writeFile(device.path('hosts.json'), content);
    const restarted = await device.restart();
    await restarted.unlock();
    const { id, createdAt, updatedAt, ...input } = legacyHost({ name: 'neu' });
    expect([id, createdAt, updatedAt]).toHaveLength(3);
    const saved = await restarted.hosts.upsert(input);
    await restarted.hosts.remove({ id: saved.id });
    await restarted.hosts.upsert(input);
    expect(names(restarted)).toEqual(['neu']);
    expect(await readFile(device.path('hosts.json'), 'utf8')).toBe(content);
    expect(restarted.log.error).toHaveBeenCalled();
  });

  it('ein unbrauchbarer Eintrag in hosts.json bleibt dort stehen, die anderen werden uebernommen', async () => {
    const { device } = await oldInstallation('default');
    const good = legacyHost();
    await writeLegacy(device, [null, { id: 'x', host: 'ohne-port' }, good]);
    await device.unlock();
    expect(names(device)).toEqual([good.name]);
    expect(await readJson(device.path('hosts.json'))).toEqual([null, { id: 'x', host: 'ohne-port' }]);
  });
});
