import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as kdbxweb from 'kdbxweb';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostRecord } from '../src/host-entries.js';
import type { KdbxVault } from '../src/kdbx-vault.js';
import { cheapVault } from './kdf-helpers.js';

const PW = 'pw-1234567890';
const ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

let dir: string;
let file: string;
let vault: KdbxVault;

function record(id = ID, name = 'Web'): HostRecord {
  return { id, title: name, data: { id, name, host: '10.0.0.1' } };
}

/** Bearbeitet die Datei so, wie es ein anderes Programm (KeePassXC) tun wuerde. */
async function editFile(change: (db: kdbxweb.Kdbx) => void): Promise<void> {
  const credentials = new kdbxweb.Credentials(kdbxweb.ProtectedValue.fromString(PW));
  const db = await kdbxweb.Kdbx.load(new Uint8Array(await readFile(file)).buffer, credentials);
  change(db);
  await writeFile(file, new Uint8Array(await db.save()));
}

function hostEntries(db: kdbxweb.Kdbx): kdbxweb.KdbxEntry[] {
  return [...db.getDefaultGroup().allEntries()].filter((entry) => entry.fields.has('SSHCentralHost'));
}

async function reopen(): Promise<KdbxVault> {
  const next = cheapVault(file);
  await next.unlock(PW);
  return next;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ssh-central-hosts-'));
  file = join(dir, 'vault.kdbx');
  vault = cheapVault(file);
  await vault.create(PW);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('KdbxVault: Hosts', () => {
  it('ein Eintrag je Host in "SSH Central App/Hosts", Daten geschuetzt, Titel lesbar', async () => {
    await vault.saveHosts(() => [record(), record('kein-uuid', 'DB')]);
    await editFile((db) => {
      const entries = hostEntries(db);
      expect(entries.map((entry) => entry.fields.get('Title'))).toEqual(['Web', 'DB']);
      expect(entries.every((entry) => entry.fields.get('SSHCentralHost') instanceof kdbxweb.ProtectedValue)).toBe(true);
      expect(entries[0]!.parentGroup?.name).toBe('Hosts');
      expect(entries[0]!.parentGroup?.parentGroup?.name).toBe('SSH Central App');
      expect(Buffer.from(entries[0]!.uuid.toBytes()).toString('hex')).toBe(ID.replaceAll('-', ''));
    });
    expect((await reopen()).listHosts()).toEqual([record(), record('kein-uuid', 'DB')]);
  });

  it('schreibt nicht, wenn nichts zu speichern ist', async () => {
    const before = await readFile(file);
    await vault.saveHosts(() => []);
    await vault.deleteHost('unbekannt');
    expect((await readFile(file)).equals(before)).toBe(true);
  });

  it('in KeePassXC in die Wurzel verschoben: bleibt Host, wird kein Passwort', async () => {
    await vault.saveHosts(() => [record()]);
    await editFile((db) => db.move(hostEntries(db)[0]!, db.getDefaultGroup()));
    const next = await reopen();
    expect(next.listHosts()).toEqual([record()]);
    expect(next.listEntries()).toEqual([]);
    const entryId = Buffer.from(ID.replaceAll('-', ''), 'hex').toString('base64');
    expect(next.getSecret(entryId, 'title')).toBeUndefined();
    await expect(next.deleteEntry(entryId)).rejects.toThrow('Eintrag nicht gefunden.');
  });

  it('in KeePassXC dupliziert: der Host erscheint einmal und das Loeschen erfasst beide', async () => {
    await vault.saveHosts(() => [record()]);
    await editFile((db) => {
      const original = hostEntries(db)[0]!;
      db.importEntry(original, original.parentGroup!, db);
    });
    const next = await reopen();
    expect(next.listHosts()).toEqual([record()]);
    await next.deleteHost(ID);
    expect(next.listHosts()).toEqual([]);
  });

  it('unlesbarer Eintrag: verdeckt nichts, wird gezaehlt und nicht ueberschrieben', async () => {
    await vault.saveHosts(() => [record(), record('zweiter', 'DB')]);
    await editFile((db) => hostEntries(db)[0]!.fields.set('SSHCentralHost', '{kaputt'));
    const next = await reopen();
    expect(next.listHosts().map((host) => host.id)).toEqual(['zweiter']);
    expect(next.countUnreadableHosts()).toBe(1);
    expect(await next.saveHosts(() => [record()])).toEqual([]);
    await editFile((db) => expect(hostEntries(db)[0]!.fields.get('SSHCentralHost')).toBe('{kaputt'));
  });

  it('geloescht heisst Papierkorb: Zeitpunkt bekannt, erneutes Speichern holt ihn zurueck', async () => {
    await vault.saveHosts(() => [record()]);
    expect(vault.hostDeletedAt(ID)).toBeUndefined();
    await vault.deleteHost(ID);
    expect(vault.hostDeletedAt(ID)).toBeGreaterThan(0);
    expect(vault.listHosts()).toEqual([]);
    await vault.saveHosts(() => [record(ID, 'zurueck')]);
    const next = await reopen();
    expect(next.listHosts()).toEqual([record(ID, 'zurueck')]);
    expect(next.hostDeletedAt(ID)).toBeUndefined();
  });

  it('ohne Papierkorb geloescht: Host laesst sich neu anlegen und uebersteht den naechsten Merge', async () => {
    await editFile((db) => (db.meta.recycleBinEnabled = false));
    vault = await reopen();
    await vault.saveHosts(() => [record()]);
    await vault.deleteHost(ID);
    expect(vault.hostDeletedAt(ID)).toBeGreaterThan(0);
    await vault.saveHosts(() => [record()]);

    const other = await reopen();
    await other.createEntry({ title: 'fremd' });
    await vault.createEntry({ title: 'loest den Merge aus' });
    expect((await reopen()).listHosts()).toEqual([record()]);
  });

  it('beide Geraete legen denselben Host unabhaengig an: ein Eintrag, eine Gruppe', async () => {
    const other = await reopen();
    await vault.saveHosts(() => [record()]);
    await other.saveHosts(() => [record(), record('nur-b', 'B')]);
    await editFile((db) => {
      expect(hostEntries(db)).toHaveLength(2);
      const groups = [...db.getDefaultGroup().allGroups()].map((group) => group.name);
      expect(groups.filter((name) => name === 'Hosts' || name === 'SSH Central App')).toHaveLength(2);
    });
  });

  it('beide loeschen in einer Datenbank ohne Papierkorb-Gruppe: es entsteht nur ein Papierkorb', async () => {
    await vault.saveHosts(() => [record('a', 'A'), record('b', 'B')]);
    await editFile((db) => {
      const bin = db.getGroup(db.meta.recycleBinUuid!)!;
      db.move(bin, null);
      db.meta.recycleBinUuid = new kdbxweb.KdbxUuid();
    });
    vault = await reopen();
    const other = await reopen();
    await vault.deleteHost('a');
    await other.deleteHost('b');
    const next = await reopen();
    expect(next.listHosts()).toEqual([]);
  });

  it('knowsEntry kennt vorhandene und geloeschte Eintraege', async () => {
    const id = await vault.createEntry({ title: 'pw' });
    expect(vault.knowsEntry(id)).toBe(true);
    await vault.deleteEntry(id);
    expect(vault.knowsEntry(id)).toBe(true);
    expect(vault.knowsEntry('unbekannt')).toBe(false);
  });
});
