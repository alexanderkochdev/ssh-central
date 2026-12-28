import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as kdbxweb from 'kdbxweb';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerArgon2 } from '../src/argon2.js';
import { pendingVaultAccess } from '../src/exclusive.js';
import { KdbxVault } from '../src/kdbx-vault.js';
import { KDF_TARGET } from '../src/kdf.js';
import { CHEAP_KDF, cheapVault, editFile, OLD_KDF, oldVault, readKdf, setKdf } from './kdf-helpers.js';

const PW = 'pw-1234567890';
const MIB = 1024 * 1024;
const { Argon2d, Argon2id, Aes } = kdbxweb.Consts.KdfId;

let dir: string;
let file: string;

interface Internals {
  replaceFile: (data: ArrayBuffer) => Promise<void>;
  assertReadable: () => Promise<void>;
}

function spyOnWrites() {
  return vi.spyOn(KdbxVault.prototype as unknown as Internals, 'replaceFile');
}

async function unlock(vault = cheapVault(file), password = PW): Promise<KdbxVault> {
  await vault.unlock(password);
  return vault;
}

/** Alter Tresor mit Passwort (samt Historie), Host und Einstellungen. */
async function createOldVault(): Promise<string> {
  const old = oldVault(file);
  await old.create(PW);
  const id = await old.createEntry({ title: 'Server', userName: 'root', password: 'alt' });
  await old.updateEntry(id, { title: 'Server', password: 'neu' });
  await old.saveHosts(() => [{ id: 'host-1', title: 'Web', data: { id: 'host-1', name: 'Web' } }]);
  await old.writeSettings(() => ({ autoLockMinutes: 42 }));
  old.lock();
  return id;
}

async function expectContent(vault: KdbxVault, id: string): Promise<void> {
  expect(vault.getSecret(id, 'password')).toBe('neu');
  expect(vault.listHosts().map((host) => host.title)).toEqual(['Web']);
  expect(await vault.readSettings()).toEqual({ autoLockMinutes: 42 });
}

beforeEach(async () => {
  await registerArgon2();
  dir = await mkdtemp(join(tmpdir(), 'ssh-central-kdf-'));
  file = join(dir, 'vault.kdbx');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('KDF-Zielwerte', () => {
  it('Produktionswerte: ein neuer Tresor traegt Argon2id, 256 MiB, 3 Durchlaeufe, 4 Bahnen im Dateikopf', async () => {
    await new KdbxVault(file).create(PW);
    // Bewusst als Zahlen: eine versehentliche Aenderung der Konstante soll hier auffallen.
    expect(await readKdf(file)).toEqual({
      uuid: Argon2id,
      memoryBytes: 268_435_456,
      iterations: 3,
      parallelism: 4,
    });
    expect(KDF_TARGET).toEqual({ memoryBytes: 256 * MIB, iterations: 3, parallelism: 4 });
  }, 30_000);

  it('Produktionswerte: ein alter Tresor wird auf dasselbe Ziel gehoben', async () => {
    await createOldVault();
    expect(await readKdf(file)).toMatchObject({ uuid: Argon2id, ...OLD_KDF });
    const vault = await unlock(new KdbxVault(file));
    expect(await vault.strengthenKdf()).toBe('strengthened');
    expect(await readKdf(file)).toEqual({ uuid: Argon2id, ...KDF_TARGET });
  }, 30_000);
});

describe('KdbxVault.strengthenKdf', () => {
  it('hebt einen alten Tresor an; Passwoerter, Historie, Hosts und Einstellungen bleiben', async () => {
    const id = await createOldVault();
    const vault = await unlock();
    expect(await vault.strengthenKdf()).toBe('strengthened');

    expect(await readKdf(file)).toEqual({ uuid: Argon2id, ...CHEAP_KDF });
    await expectContent(vault, id);
    await expectContent(await unlock(), id);
    await editFile(file, PW, (db) => {
      const entry = [...db.getDefaultGroup().allEntries()].find((item) => item.uuid.id === id)!;
      expect(entry.history.map((item) => (item.fields.get('Password') as kdbxweb.ProtectedValue).getText())).toEqual([
        'alt',
      ]);
    });
    // Keine schwache Sicherungskopie daneben.
    expect(await readdir(dir)).toEqual(['vault.kdbx']);
  });

  it('kostet genau einen Schreibvorgang; der zweite Unlock schreibt nichts', async () => {
    await createOldVault();
    const writes = spyOnWrites();
    await (await unlock()).strengthenKdf();
    expect(writes).toHaveBeenCalledTimes(1);

    const before = await readFile(file);
    expect(await (await unlock()).strengthenKdf()).toBe('unchanged');
    expect(writes).toHaveBeenCalledTimes(1);
    expect((await readFile(file)).equals(before)).toBe(true);
  });

  it('laesst einen staerkeren Tresor unberuehrt, auch mit weniger Bahnen', async () => {
    await createOldVault();
    const strong = { memoryBytes: 4 * MIB, iterations: 5, parallelism: 1 };
    await editFile(file, PW, (db) => setKdf(db, strong));
    const before = await readFile(file);
    expect(await (await unlock()).strengthenKdf()).toBe('unchanged');
    expect((await readFile(file)).equals(before)).toBe(true);
  });

  it.each([
    [
      'mehr Speicher, weniger Durchlaeufe',
      { memoryBytes: 8 * MIB, iterations: 1, parallelism: 1 },
      { memoryBytes: 8 * MIB, iterations: 3, parallelism: 2 },
    ],
    [
      'weniger Speicher, mehr Durchlaeufe und Bahnen',
      { memoryBytes: MIB, iterations: 9, parallelism: 8 },
      { memoryBytes: 2 * MIB, iterations: 9, parallelism: 8 },
    ],
  ])('%s: hebt nur an, senkt nie', async (_name, before, after) => {
    await createOldVault();
    await editFile(file, PW, (db) => setKdf(db, before));
    expect(await (await unlock()).strengthenKdf()).toBe('strengthened');
    expect(await readKdf(file)).toEqual({ uuid: Argon2id, ...after });
  });

  it('behaelt die Variante Argon2d', async () => {
    const id = await createOldVault();
    await editFile(file, PW, (db) => setKdf(db, OLD_KDF, Argon2d));
    await (await unlock()).strengthenKdf();
    expect(await readKdf(file)).toEqual({ uuid: Argon2d, ...CHEAP_KDF });
    await expectContent(await unlock(), id);
  });

  it('laesst AES-KDF unveraendert, auch beim Speichern und beim Passwortwechsel', async () => {
    const id = await createOldVault();
    await editFile(file, PW, (db) => db.setKdf(Aes));
    const before = await readFile(file);
    const vault = await unlock();
    expect(await vault.strengthenKdf()).toBe('foreign');
    expect((await readFile(file)).equals(before)).toBe(true);
    await vault.createEntry({ title: 'neu' });
    await vault.changeMasterPassword(PW, 'neues-passwort-1');
    expect((await readKdf(file)).uuid).toBe(Aes);
    await expectContent(await unlock(cheapVault(file), 'neues-passwort-1'), id);
  });

  it('gescheitertes Schreiben: Datei unveraendert, Tresor offen, normales Speichern geht, naechster Unlock holt nach', async () => {
    const id = await createOldVault();
    const before = await readFile(file);
    const vault = await unlock();
    const writes = spyOnWrites().mockRejectedValueOnce(new Error('Platte voll'));
    await expect(vault.strengthenKdf()).rejects.toThrow('Platte voll');

    expect((await readFile(file)).equals(before)).toBe(true);
    expect(await readdir(dir)).toEqual(['vault.kdbx']);
    expect(vault.isUnlocked).toBe(true);
    await expectContent(vault, id);

    writes.mockClear();
    await vault.createEntry({ title: 'danach' });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(await readKdf(file)).toMatchObject(OLD_KDF);

    const next = await unlock();
    expect(next.listEntries().map((entry) => entry.fields.title)).toEqual(['Server', 'danach']);
    expect(await next.strengthenKdf()).toBe('strengthened');
    expect(await readKdf(file)).toMatchObject(CHEAP_KDF);
  });

  it('zu wenig Speicher fuer Argon2: der Tresor bleibt mit den alten Werten benutzbar', async () => {
    const id = await createOldVault();
    const vault = await unlock();
    vi.spyOn(kdbxweb.Kdbx.prototype, 'save').mockRejectedValueOnce(new Error('Memory allocation error'));
    await expect(vault.strengthenKdf()).rejects.toThrow('Memory allocation error');
    await vault.createEntry({ title: 'danach' });
    expect(await readKdf(file)).toMatchObject(OLD_KDF);
    await expectContent(await unlock(), id);
  });

  it('laesst sich das Ergebnis nicht wieder oeffnen, bleibt die Datei bytegleich', async () => {
    await createOldVault();
    const before = await readFile(file);
    const vault = await unlock();
    const writes = spyOnWrites();
    const realSave = kdbxweb.Kdbx.prototype.save;
    vi.spyOn(kdbxweb.Kdbx.prototype, 'save').mockImplementationOnce(async function (this: kdbxweb.Kdbx) {
      const data = await realSave.call(this);
      const bytes = new Uint8Array(data);
      bytes[bytes.length - 40]! ^= 0xff;
      return data;
    });
    await expect(vault.strengthenKdf()).rejects.toThrow(/nicht wieder öffnen/);
    expect(writes).not.toHaveBeenCalled();
    expect((await readFile(file)).equals(before)).toBe(true);

    await vault.createEntry({ title: 'danach' });
    expect((await unlock()).listEntries()).toHaveLength(2);
  });

  it('gesperrt: Fehler statt Schreibvorgang', async () => {
    await createOldVault();
    await expect(cheapVault(file).strengthenKdf()).rejects.toThrow(/nicht entsperrt/);
  });
});

describe('KDF und Zusammenfuehren', () => {
  it('A verstaerkt, B (vorher entsperrt) speichert: die Staerke bleibt', async () => {
    await createOldVault();
    const a = await unlock();
    const b = await unlock();
    await a.strengthenKdf();
    await b.createEntry({ title: 'von B' });
    expect(await readKdf(file)).toMatchObject(CHEAP_KDF);
    expect((await unlock()).listEntries()).toHaveLength(2);
  });

  it('eine alte App schreibt schwach zurueck: das naechste Speichern stellt die Staerke wieder her', async () => {
    await createOldVault();
    const weak = join(dir, 'weak.kdbx');
    await copyFile(file, weak);
    const old = await unlock(oldVault(weak));
    await old.createEntry({ title: 'von alter App' });
    const a = await unlock();
    await a.strengthenKdf();

    // Version 1.6.0 ueberschreibt blind mit dem Kopf, den sie beim Entsperren gelesen hat.
    await copyFile(weak, file);
    expect(await readKdf(file)).toMatchObject(OLD_KDF);
    await a.createEntry({ title: 'von A' });
    expect(await readKdf(file)).toMatchObject(CHEAP_KDF);
    expect((await unlock()).listEntries().map((entry) => entry.fields.title)).toEqual([
      'Server',
      'von alter App',
      'von A',
    ]);
  });

  it('beide verstaerken gleichzeitig: ein Schreibvorgang, beide Staende gueltig', async () => {
    const id = await createOldVault();
    const a = await unlock();
    const b = await unlock();
    const writes = spyOnWrites();
    const results = await Promise.all([a.strengthenKdf(), b.strengthenKdf()]);
    expect(results).toEqual(['strengthened', 'unchanged']);
    expect(writes).toHaveBeenCalledTimes(1);
    await b.createEntry({ title: 'von B' });
    await a.createEntry({ title: 'von A' });
    expect(await readKdf(file)).toMatchObject(CHEAP_KDF);
    const fresh = await unlock();
    await expectContent(fresh, id);
    expect(fresh.listEntries()).toHaveLength(3);
  });

  it('auf einem anderen Geraet WAEHREND der Verstaerkung geaendert: nichts geht verloren', async () => {
    await createOldVault();
    const other = join(dir, 'other.kdbx');
    await copyFile(file, other);
    await (await unlock(oldVault(other))).createEntry({ title: 'dazwischen' });
    const vault = await unlock();
    const realSave = kdbxweb.Kdbx.prototype.save;
    vi.spyOn(kdbxweb.Kdbx.prototype, 'save').mockImplementationOnce(async function (this: kdbxweb.Kdbx) {
      const data = await realSave.call(this);
      await copyFile(other, file);
      return data;
    });
    expect(await vault.strengthenKdf()).toBe('strengthened');
    expect(await readKdf(file)).toMatchObject(CHEAP_KDF);
    expect((await unlock()).listEntries()).toHaveLength(2);
  });

  it('in KeePassXC teils staerker, teils schwaecher: je Wert gilt der staerkere', async () => {
    const vault = cheapVault(file);
    await vault.create(PW);
    await editFile(file, PW, (db) => setKdf(db, { memoryBytes: 8 * MIB, iterations: 1, parallelism: 1 }));
    await vault.createEntry({ title: 'neu' });
    expect(await readKdf(file)).toEqual({ uuid: Argon2id, memoryBytes: 8 * MIB, iterations: 3, parallelism: 2 });
  });

  it('auf AES-KDF umgestellt, waehrend der Tresor offen war: Argon2 bleibt', async () => {
    const vault = cheapVault(file);
    await vault.create(PW);
    await editFile(file, PW, (db) => db.setKdf(Aes));
    await vault.createEntry({ title: 'neu' });
    expect(await readKdf(file)).toEqual({ uuid: Argon2id, ...CHEAP_KDF });
  });

  it('von AES-KDF auf Argon2 umgestellt: Argon2 wird uebernommen', async () => {
    await createOldVault();
    await editFile(file, PW, (db) => db.setKdf(Aes));
    const vault = await unlock();
    await editFile(file, PW, (db) => setKdf(db, CHEAP_KDF, Argon2id));
    await vault.createEntry({ title: 'neu' });
    expect(await readKdf(file)).toEqual({ uuid: Argon2id, ...CHEAP_KDF });
  });

  it('AES-KDF auf beiden Seiten: die hoehere Rundenzahl gilt', async () => {
    const setRounds = (db: kdbxweb.Kdbx, rounds: number): void => {
      db.setKdf(Aes);
      db.header.kdfParameters!.set('R', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(rounds));
    };
    await createOldVault();
    await editFile(file, PW, (db) => setRounds(db, 2_000));
    const vault = await unlock();
    await editFile(file, PW, (db) => setRounds(db, 1_000));
    await vault.createEntry({ title: 'neu' });
    await editFile(file, PW, (db) => expect(Number(db.header.kdfParameters!.get('R'))).toBe(2_000));
  });
});

describe('KDF beim Wechsel des Master-Passworts', () => {
  it('hebt die Werte mit an und prueft das Ergebnis vor dem Ersetzen', async () => {
    const id = await createOldVault();
    const vault = await unlock();
    const verify = vi.spyOn(KdbxVault.prototype as unknown as Internals, 'assertReadable');
    await vault.changeMasterPassword(PW, 'neues-passwort-1');
    expect(verify).toHaveBeenCalledTimes(1);
    expect(await readKdf(file)).toEqual({ uuid: Argon2id, ...CHEAP_KDF });
    await vault.changeMasterPassword('neues-passwort-1', 'neues-passwort-1');
    expect(verify).toHaveBeenCalledTimes(1);
    await expectContent(await unlock(cheapVault(file), 'neues-passwort-1'), id);
    await expect(unlock()).rejects.toThrow(/falsch/);
  });

  it('senkt staerkere Werte nicht', async () => {
    await createOldVault();
    const strong = { memoryBytes: 4 * MIB, iterations: 5, parallelism: 1 };
    await editFile(file, PW, (db) => setKdf(db, strong));
    await (await unlock()).changeMasterPassword(PW, 'neues-passwort-1');
    expect(await readKdf(file)).toMatchObject(strong);
  });
});

describe('Datei laesst sich nicht schreiben', () => {
  it('echter Dateisystemfehler: Tresor bleibt offen, Datei bytegleich', async () => {
    const id = await createOldVault();
    const before = await readFile(file);
    const vault = await unlock();
    // Ein Ordner an der Stelle der temporaeren Datei laesst das Schreiben auch als root scheitern.
    await mkdir(`${file}.tmp`);
    await expect(vault.strengthenKdf()).rejects.toThrow(/nicht gespeichert/);
    expect((await readFile(file)).equals(before)).toBe(true);
    await expectContent(vault, id);

    await rm(`${file}.tmp`, { recursive: true });
    expect(await vault.strengthenKdf()).toBe('strengthened');
  });
});

describe('pendingVaultAccess', () => {
  it('wartet auf laufende Schreibvorgaenge und ist sonst undefined', async () => {
    const vault = cheapVault(file);
    await vault.create(PW);
    await vi.waitFor(() => expect(pendingVaultAccess()).toBeUndefined());
    const saving = vault.createEntry({ title: 'kurz vor dem Beenden' });
    const pending = pendingVaultAccess();
    expect(pending).toBeInstanceOf(Promise);
    await pending;
    vault.lock();
    await saving;
    expect((await unlock()).listEntries()).toHaveLength(1);
  });
});
