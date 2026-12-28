import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as kdbxweb from 'kdbxweb';
import { copyFile, lstat, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KdbxVault } from '../src/kdbx-vault.js';
import { VaultError } from '../src/types.js';
import { fastVault } from './kdf-helpers.js';

/**
 * Zwei Geraete, eine Datei: `a` und `b` haben dieselbe .kdbx gleichzeitig entsperrt. Es laufen echte
 * KDBX-Dateien und das echte Argon2, nur die Uhr wird gestellt (KDBX speichert ganze Sekunden).
 */
const PW = 'pw-1234567890';
const START = new Date('2026-01-01T10:00:00.700Z').getTime();

let dir: string;
let file: string;
let a: KdbxVault;
let b: KdbxVault;

function advance(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

async function open(path = file, password = PW): Promise<KdbxVault> {
  const vault = fastVault(path);
  await vault.unlock(password);
  return vault;
}

async function loadRaw(password = PW): Promise<kdbxweb.Kdbx> {
  const bytes = await readFile(file);
  const credentials = new kdbxweb.Credentials(kdbxweb.ProtectedValue.fromString(password));
  return kdbxweb.Kdbx.load(new Uint8Array(bytes).buffer, credentials);
}

function titles(vault: KdbxVault): (string | undefined)[] {
  return vault
    .listEntries()
    .map((entry) => entry.fields.title)
    .sort();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  dir = await mkdtemp(join(tmpdir(), 'ssh-central-sync-'));
  file = join(dir, 'vault.kdbx');
  a = fastVault(file);
  await a.create(PW);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

describe('KdbxVault: gleichzeitige Aenderungen zweier Geraete', () => {
  it('A legt an, B legt an: beide Eintraege bleiben', async () => {
    b = await open();
    await a.createEntry({ title: 'von A' });
    advance(5_000);
    await b.createEntry({ title: 'von B' });

    expect(titles(b)).toEqual(['von A', 'von B']);
    expect(titles(await open())).toEqual(['von A', 'von B']);
  });

  it('A bearbeitet X, B bearbeitet Y: beide Aenderungen bleiben', async () => {
    const x = await a.createEntry({ title: 'X', password: 'x1' });
    const y = await a.createEntry({ title: 'Y', password: 'y1' });
    b = await open();
    advance(5_000);
    await a.updateEntry(x, { title: 'X', password: 'x2' });
    advance(5_000);
    await b.updateEntry(y, { title: 'Y', password: 'y2' });

    const fresh = await open();
    expect(fresh.getSecret(x, 'password')).toBe('x2');
    expect(fresh.getSecret(y, 'password')).toBe('y2');
  });

  it('A loescht X, B bearbeitet Y: X bleibt geloescht', async () => {
    const x = await a.createEntry({ title: 'X' });
    const y = await a.createEntry({ title: 'Y', password: 'y1' });
    b = await open();
    await a.deleteEntry(x);
    await b.updateEntry(y, { title: 'Y', password: 'y2' });

    const fresh = await open();
    expect(titles(fresh)).toEqual(['Y']);
    expect(fresh.getSecret(y, 'password')).toBe('y2');
  });

  it('A loescht X (Papierkorb aus), B bearbeitet Y: X bleibt geloescht', async () => {
    const x = await a.createEntry({ title: 'X' });
    const y = await a.createEntry({ title: 'Y' });
    const raw = await loadRaw();
    raw.meta.recycleBinEnabled = false;
    await writeFile(file, new Uint8Array(await raw.save()));
    a = await open();
    b = await open();
    await a.deleteEntry(x);
    await b.updateEntry(y, { title: 'Y2' });
    expect(titles(await open())).toEqual(['Y2']);
  });

  it('derselbe Eintrag auf beiden Seiten: der neuere gewinnt, der aeltere bleibt in der Historie', async () => {
    const x = await a.createEntry({ title: 'X', password: 'start' });
    b = await open();
    advance(5_000);
    await a.updateEntry(x, { title: 'X', password: 'aelter (A)' });
    advance(5_000);
    await b.updateEntry(x, { title: 'X', password: 'neuer (B)' });

    expect((await open()).getSecret(x, 'password')).toBe('neuer (B)');
    const entry = [...(await loadRaw()).getDefaultGroup().allEntries()].find((item) => item.uuid.id === x)!;
    const history = entry.history.map((item) => (item.fields.get('Password') as kdbxweb.ProtectedValue).getText());
    expect(history).toEqual(['start', 'aelter (A)']);
  });

  it('eine fremde Aenderung in derselben Sekunde wie der eigene letzte Stand geht nicht verloren', async () => {
    const x = await a.createEntry({ title: 'X', password: 'v1' });
    b = await open();
    advance(100);
    await b.updateEntry(x, { title: 'X', password: 'v2' });
    await a.createEntry({ title: 'anderer' });

    expect(a.getSecret(x, 'password')).toBe('v2');
    expect((await open()).getSecret(x, 'password')).toBe('v2');
  });

  it('beide aendern denselben Eintrag in derselben Sekunde: kein Stand verschwindet spurlos', async () => {
    const x = await a.createEntry({ title: 'X', password: 'v1' });
    b = await open();
    await a.updateEntry(x, { title: 'X', password: 'von A' });
    await b.updateEntry(x, { title: 'X', password: 'von B' });

    const entry = [...(await loadRaw()).getDefaultGroup().allEntries()].find((item) => item.uuid.id === x)!;
    const values = [entry, ...entry.history].map((item) =>
      (item.fields.get('Password') as kdbxweb.ProtectedValue).getText(),
    );
    expect(values).toEqual(expect.arrayContaining(['v1', 'von A', 'von B']));
  });

  it('App-Settings: unabhaengig angelegt bleibt es bei einer Gruppe und einem Eintrag', async () => {
    b = await open();
    await a.writeSettings(() => ({ autoLockMinutes: 5 }));
    advance(5_000);
    await b.writeSettings(() => ({ autoLockMinutes: 60 }));

    const fresh = await open();
    expect(await fresh.readSettings()).toEqual({ autoLockMinutes: 60 });
    const groups = (await loadRaw()).getDefaultGroup().groups.filter((group) => group.name === 'SSH Central App');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.entries).toHaveLength(1);
  });

  it('KeePass-Zusatzdaten und KDF-Einstellungen eines anderen Programms bleiben erhalten', async () => {
    const x = await a.createEntry({ title: 'X' });
    const raw = await loadRaw();
    const entry = [...raw.getDefaultGroup().allEntries()].find((item) => item.uuid.id === x)!;
    entry.customData = new Map([['KeePassXC-Browser Settings', { value: 'wichtig' }]]);
    entry.fields.set('Title', 'aus KeePassXC');
    entry.times.lastModTime = new Date(START + 60_000);
    raw.header.kdfParameters!.set('I', kdbxweb.VarDictionary.ValueType.UInt64, new kdbxweb.Int64(7));
    await writeFile(file, new Uint8Array(await raw.save()));

    await a.createEntry({ title: 'neu' });

    const result = await loadRaw();
    const merged = [...result.getDefaultGroup().allEntries()].find((item) => item.uuid.id === x)!;
    expect(merged.customData?.get('KeePassXC-Browser Settings')?.value).toBe('wichtig');
    expect((result.header.kdfParameters!.get('I') as kdbxweb.Int64).value).toBe(7);
    expect(titles(await open())).toEqual(['aus KeePassXC', 'neu']);
  });

  it('eine Aenderung WAEHREND des Speicherns wird noch eingemischt', async () => {
    b = await open();
    const other = join(dir, 'other.kdbx');
    await copyFile(file, other);
    const c = await open(other);
    await c.createEntry({ title: 'dazwischen' });

    const realSave = kdbxweb.Kdbx.prototype.save;
    vi.spyOn(kdbxweb.Kdbx.prototype, 'save').mockImplementationOnce(async function (this: kdbxweb.Kdbx) {
      const data = await realSave.call(this);
      await copyFile(other, file);
      return data;
    });
    await b.createEntry({ title: 'eigener' });
    expect(titles(await open())).toEqual(['dazwischen', 'eigener']);
  });

  it('parallele Schreibvorgaenge einer Instanz laufen nacheinander und verlieren nichts', async () => {
    await Promise.all(Array.from({ length: 8 }, (_, index) => a.createEntry({ title: `E${index}` })));
    expect(titles(await open())).toEqual(Array.from({ length: 8 }, (_, index) => `E${index}`));
    expect(await readdir(dir)).toEqual(['vault.kdbx']);
  });
});

describe('KdbxVault: Datei, die nicht ueberschrieben werden darf', () => {
  it('Master-Passwort anderswo geaendert: Fehler, Datei und eigener Stand unveraendert', async () => {
    b = await open();
    await a.createEntry({ title: 'von A' });
    await a.changeMasterPassword(PW, 'neues-passwort-1');
    const before = await readFile(file);

    await expect(b.createEntry({ title: 'von B' })).rejects.toThrow(/Master-Passwort.*geändert/);
    expect((await readFile(file)).equals(before)).toBe(true);
    // Der nicht gespeicherte Eintrag wird auch nicht angezeigt.
    expect(titles(b)).toEqual([]);

    b.lock();
    await b.unlock('neues-passwort-1');
    await b.createEntry({ title: 'von B' });
    expect(titles(b)).toEqual(['von A', 'von B']);
  });

  it('andere Datenbank mit demselben Passwort: Fehler, Datei unveraendert', async () => {
    const other = join(dir, 'other.kdbx');
    await fastVault(other).create(PW);
    await rename(other, file);
    const before = await readFile(file);
    await expect(a.createEntry({ title: 'x' })).rejects.toThrow(/andere Datenbank/);
    expect((await readFile(file)).equals(before)).toBe(true);
  });

  it('halb synchronisierte Datei: Fehler, danach geht es weiter', async () => {
    const complete = await readFile(file);
    await writeFile(file, complete.subarray(0, 200));
    await expect(a.createEntry({ title: 'x' })).rejects.toBeInstanceOf(VaultError);
    expect((await readFile(file)).length).toBe(200);

    await writeFile(file, complete);
    await a.createEntry({ title: 'y' });
    expect(titles(await open())).toEqual(['y']);
  });

  it('create ueberschreibt keine bestehende Datenbank', async () => {
    await a.createEntry({ title: 'wichtig' });
    await expect(fastVault(file).create('anderes-passwort')).rejects.toThrow(/existiert bereits/);
    expect(titles(await open())).toEqual(['wichtig']);
  });
});

describe('KdbxVault: Master-Passwort und Sperren', () => {
  it('changeMasterPassword behaelt fremde Aenderungen', async () => {
    b = await open();
    await a.createEntry({ title: 'von A' });
    await b.changeMasterPassword(PW, 'neues-passwort-1');
    expect(titles(await open(file, 'neues-passwort-1'))).toEqual(['von A']);
  });

  it('fehlgeschlagenes Speichern laesst das alte Master-Passwort gelten', async () => {
    vi.spyOn(kdbxweb.Kdbx.prototype, 'save').mockRejectedValueOnce(new Error('voll'));
    await expect(a.changeMasterPassword(PW, 'neues-passwort-1')).rejects.toThrow('voll');
    await a.createEntry({ title: 'danach' });
    expect(titles(await open())).toEqual(['danach']);
  });

  it('sofortiges Entsperren nach dem Sperren bleibt entsperrt', async () => {
    a.lock();
    expect(a.state).toBe('locked');
    await a.unlock(PW);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(a.isUnlocked).toBe(true);
  });

  it('ein laufender Speichervorgang wird beim Sperren noch fertig', async () => {
    const pending = a.createEntry({ title: 'noch schnell' });
    await vi.waitFor(async () => expect(await readdir(dir)).toBeTruthy());
    a.lock();
    await pending;
    expect(a.isUnlocked).toBe(false);
    expect(titles(await open())).toEqual(['noch schnell']);
  });

  it.skipIf(process.platform === 'win32')('ein Symlink in einen Sync-Ordner bleibt ein Symlink', async () => {
    const link = join(dir, 'link.kdbx');
    await symlink(file, link);
    const linked = await open(link);
    await linked.createEntry({ title: 'ueber Link' });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(titles(await open())).toEqual(['ueber Link']);
  });
});
