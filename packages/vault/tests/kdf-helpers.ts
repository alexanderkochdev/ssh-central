import * as kdbxweb from 'kdbxweb';
import { readFile, writeFile } from 'node:fs/promises';
import type { KdfStrength } from '../src/kdf.js';
import { KdbxVault } from '../src/kdbx-vault.js';

const KIB = 1024;
const MIB = 1024 * KIB;

/** Parameter, die SSH Central bis 1.6.1-dev.106 geschrieben hat (Standardwerte von kdbxweb). */
export const OLD_KDF: KdfStrength = { memoryBytes: MIB, iterations: 2, parallelism: 1 };
/** Billiges Ziel fuer Tests: in jedem Wert ueber OLD_KDF, kostet aber nur wenige Millisekunden. */
export const CHEAP_KDF: KdfStrength = { memoryBytes: 2 * MIB, iterations: 3, parallelism: 2 };

export function cheapVault(path: string): KdbxVault {
  return new KdbxVault(path, { testOnlyKdfTarget: CHEAP_KDF });
}

/** Tresor wie von der alten Version: legt neue Dateien mit OLD_KDF an und verstaerkt nichts. */
export function oldVault(path: string): KdbxVault {
  return new KdbxVault(path, { testOnlyKdfTarget: OLD_KDF });
}

/** Fuer Tests, in denen es nicht um die KDF geht: so billig wie moeglich, damit die CI schnell bleibt. */
export const fastVault = oldVault;

export function credentials(password: string): kdbxweb.KdbxCredentials {
  return new kdbxweb.Credentials(kdbxweb.ProtectedValue.fromString(password));
}

/**
 * Liest die KDF-Parameter direkt aus dem unverschluesselten Dateikopf (KDBX 4), unabhaengig vom
 * Produktivcode und ohne Passwort. `M` steht dort in BYTES.
 */
export async function readKdf(path: string): Promise<KdfStrength & { uuid: string }> {
  const file = await readFile(path);
  for (let offset = 12; ;) {
    const id = file.readUInt8(offset);
    const size = file.readUInt32LE(offset + 1);
    if (id === 11) {
      const field = new Uint8Array(file.subarray(offset + 5, offset + 5 + size));
      const values = kdbxweb.VarDictionary.read(new kdbxweb.BinaryStream(field.buffer));
      return {
        uuid: Buffer.from(values.get('$UUID') as ArrayBuffer).toString('base64'),
        memoryBytes: Number(values.get('M')),
        iterations: Number(values.get('I')),
        parallelism: Number(values.get('P')),
      };
    }
    if (id === 0) {
      throw new Error('Keine KDF-Parameter im Dateikopf.');
    }
    offset += 5 + size;
  }
}

/** Bearbeitet die Datei so, wie es ein anderes Programm (KeePassXC) tun wuerde. */
export async function editFile(path: string, password: string, change: (db: kdbxweb.Kdbx) => void): Promise<void> {
  const bytes = new Uint8Array(await readFile(path)).buffer;
  const db = await kdbxweb.Kdbx.load(bytes, credentials(password));
  change(db);
  await writeFile(path, new Uint8Array(await db.save()));
}

export function setKdf(db: kdbxweb.Kdbx, strength: Partial<KdfStrength>, kdf?: string): void {
  if (kdf) {
    db.setKdf(kdf);
  }
  const { UInt32, UInt64 } = kdbxweb.VarDictionary.ValueType;
  const parameters = db.header.kdfParameters!;
  if (strength.memoryBytes !== undefined) {
    parameters.set('M', UInt64, kdbxweb.Int64.from(strength.memoryBytes));
  }
  if (strength.iterations !== undefined) {
    parameters.set('I', UInt64, kdbxweb.Int64.from(strength.iterations));
  }
  if (strength.parallelism !== undefined) {
    parameters.set('P', UInt32, strength.parallelism);
  }
}
