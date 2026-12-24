import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as kdbxweb from 'kdbxweb';

const ARGON2D = 0;
const ARGON2ID = 2;

/**
 * Tresor, den SSH Central 1.6.0 mit der frueheren Argon2-Bibliothek (`@node-rs/argon2`) geschrieben
 * hat. Reine Testdaten; bewusst als Base64, weil `.kdbx`-Dateien nie ins Repo gehoeren.
 */
const EXISTING_VAULT_PASSWORD = 'super-secret-123';
const EXISTING_VAULT = [
  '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',
  'uwAAAAA=',
].join('');

function toArrayBuffer(text: string): ArrayBuffer {
  return new Uint8Array(Buffer.from(text, 'utf8')).buffer;
}

let dir: string;

beforeEach(async () => {
  vi.resetModules();
  dir = await mkdtemp(join(tmpdir(), 'ssh-central-argon2-'));
});

afterEach(async () => {
  vi.doUnmock('argon2');
  await rm(dir, { recursive: true, force: true });
});

describe('registerArgon2', () => {
  // Zeile 1: Referenzvektor aus phc-winner-argon2 (src/test.c). Die uebrigen Werte liefern die
  // C-Referenz (`argon2`) und die Rust-Implementierung (`@node-rs/argon2`) uebereinstimmend.
  it.each([
    [
      'Argon2id 0x13 (Referenz)',
      ARGON2ID,
      0x13,
      65536,
      1,
      '09316115d5cf24ed5a15a31a3ba326e5cf32edc24702987c02b6566f61913cf7',
    ],
    ['Argon2d 0x10', ARGON2D, 0x10, 1024, 2, '82137b3eb52d1908df20116a40b60f43bdf9d8b792cfa85ea24736ff4802fbe6'],
    ['Argon2d 0x13', ARGON2D, 0x13, 1024, 2, '4145a7f3e95bfc3a8b4ce1f23ded3143739270632e6b3276749973f641fa7d07'],
    ['Argon2id 0x10', ARGON2ID, 0x10, 1024, 2, '21d4e0ff832b691160171aa2e153bf1ba369f551a9c9bed5f2e1e4d95179d3dd'],
    ['Argon2id 0x13', ARGON2ID, 0x13, 1024, 2, '9047cd41b3ef93a43b868916e89aef9f53236fd91d4ff23b3975432acbe26b39'],
  ] as const)('%s liefert den bekannten Hash', async (_name, type, version, memory, parallelism, expected) => {
    const { registerArgon2 } = await import('../src/argon2.js');
    await registerArgon2();
    const hash = await kdbxweb.CryptoEngine.argon2(
      toArrayBuffer('password'),
      toArrayBuffer('somesalt'),
      memory,
      2,
      32,
      parallelism,
      type,
      version,
    );
    expect(Buffer.from(hash).toString('hex')).toBe(expected);
  });

  it('entsperrt einen Tresor aus einer frueheren Version', async () => {
    const { KdbxVault } = await import('../src/kdbx-vault.js');
    const file = join(dir, 'vault.kdbx');
    await writeFile(file, Buffer.from(EXISTING_VAULT, 'base64'));
    const vault = new KdbxVault(file);
    await vault.unlock(EXISTING_VAULT_PASSWORD);
    expect(vault.listEntries().map((entry) => entry.fields.title)).toEqual(['Bestand']);
  });

  it('meldet ein nicht ladbares natives Modul verstaendlich und behaelt die Ursache', async () => {
    const loadError = new Error('The specified module could not be found.');
    vi.doMock('argon2', () => {
      throw loadError;
    });
    const { registerArgon2 } = await import('../src/argon2.js');
    const error = await registerArgon2().then(
      () => undefined,
      (reason: unknown) => reason as Error,
    );
    expect(error?.name).toBe('VaultError');
    expect(error?.message).toContain('Verschlüsselungskomponente');
    expect(error?.message).not.toContain('npm');
    const causes: unknown[] = [];
    for (let cause = error?.cause; cause instanceof Error; cause = cause.cause) {
      causes.push(cause);
    }
    expect(causes).toContain(loadError);
  });
});
