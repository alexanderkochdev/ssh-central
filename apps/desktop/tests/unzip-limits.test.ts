import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractZip, ZIP_LIMITS, ZipLimitError } from '../src/main/plugin/unzip.js';
import { makePluginManager, pluginFiles, zipBuffer } from './helpers/plugin-fixtures.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'unzip-limits-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Setzt die angegebene Groesse in allen Kopfdaten auf 1 Byte (luegendes Archiv). */
function understateSizes(zip: Buffer): Buffer {
  const forged = Buffer.from(zip);
  for (let offset = 0; offset < forged.length - 4; offset += 1) {
    const signature = forged.readUInt32LE(offset);
    if (signature === 0x04034b50) forged.writeUInt32LE(1, offset + 22);
    if (signature === 0x02014b50) forged.writeUInt32LE(1, offset + 24);
  }
  return forged;
}

describe('extractZip: Grenzen', () => {
  const limits = { maxBytes: 100_000, maxFiles: 3 };

  it('entpackt bis genau an die Grenze', async () => {
    const zip = zipBuffer({ a: Buffer.alloc(60_000), b: Buffer.alloc(40_000), c: '' });
    expect(await extractZip(zip, join(dir, 'out'), limits)).toHaveLength(3);
  });

  it('bricht bei zu vielen Bytes ueber alle Dateien ab', async () => {
    const zip = zipBuffer({ a: Buffer.alloc(60_000), b: Buffer.alloc(40_001) });
    await expect(extractZip(zip, join(dir, 'out'), limits)).rejects.toThrow(ZipLimitError);
  });

  it('zaehlt echte statt angegebener Groessen', async () => {
    const zip = understateSizes(zipBuffer({ bombe: Buffer.alloc(5_000_000) }));
    expect(zip.length).toBeLessThan(limits.maxBytes);
    await expect(extractZip(zip, join(dir, 'out'), limits)).rejects.toThrow(ZipLimitError);
    expect((await readFile(join(dir, 'out', 'bombe'))).length).toBeLessThanOrEqual(limits.maxBytes);
  });

  it('bricht bei zu vielen Dateien ab, bevor etwas geschrieben wird', async () => {
    const zip = zipBuffer({ a: '1', b: '2', c: '3', d: '4' });
    await expect(extractZip(zip, join(dir, 'out'), limits)).rejects.toThrow(ZipLimitError);
    expect(await readdir(dir)).toEqual([]);
  });

  it('meldet beschaedigte Archive als Fehler, ohne den Prozess zu gefaehrden', async () => {
    const zip = zipBuffer({ a: Buffer.from('hallo welt '.repeat(500)) });
    const broken = Buffer.from(zip);
    broken.fill(0xff, 35, 60);
    await expect(extractZip(broken, join(dir, 'out'))).rejects.toThrow();
    await expect(extractZip(Buffer.from('kein zip'), join(dir, 'out'))).rejects.toThrow();
  });
});

it('die Standardgrenzen gelten auch fuer die manuelle ZIP-Installation', async () => {
  expect(ZIP_LIMITS).toEqual({ maxBytes: 200 * 1024 * 1024, maxFiles: 5000 });
  const files = pluginFiles();
  for (let index = 0; index < 5000; index += 1) files[`f/${index}`] = '';
  const zipPath = join(dir, 'viele.zip');
  await writeFile(zipPath, zipBuffer(files));
  const manager = makePluginManager(join(dir, 'plugins'));

  await expect(manager.installFromZip(zipPath)).rejects.toThrow(ZipLimitError);
  expect(await readdir(join(dir, 'plugins'))).toEqual([]);
});
