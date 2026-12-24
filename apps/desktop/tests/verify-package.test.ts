import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findMissingWindowsDlls, readPeImports } from '../scripts/verify-package.mjs';

const SECTION_ADDRESS = 0x1000;
const SECTION_OFFSET = 0x200;

/** Kleinste PE32+-Datei mit einer Sektion, die nur die Import-Tabellen enthaelt. */
function makePe(imports: string[], delayImports: string[] = []): Buffer {
  const file = Buffer.alloc(0x1000);
  const header = 0x80;
  const optionalHeader = header + 24;
  const directories = optionalHeader + 112;
  const section = optionalHeader + 240;
  file.write('MZ', 0, 'latin1');
  file.writeUInt32LE(header, 0x3c);
  file.write('PE\0\0', header, 'latin1');
  file.writeUInt16LE(1, header + 6);
  file.writeUInt16LE(240, header + 20);
  file.writeUInt16LE(0x20b, optionalHeader);
  file.writeUInt32LE(16, directories - 4);
  file.writeUInt32LE(SECTION_ADDRESS, section + 12);
  file.writeUInt32LE(file.length - SECTION_OFFSET, section + 16);
  file.writeUInt32LE(SECTION_OFFSET, section + 20);

  let names = 0x800;
  const writeTable = (directory: number, table: number, entrySize: number, nameOffset: number, dlls: string[]) => {
    file.writeUInt32LE(SECTION_ADDRESS + table - SECTION_OFFSET, directories + directory * 8);
    dlls.forEach((dll, index) => {
      file.writeUInt32LE(SECTION_ADDRESS + names - SECTION_OFFSET, table + index * entrySize + nameOffset);
      names += file.write(`${dll}\0`, names, 'latin1');
    });
  };
  writeTable(1, 0x200, 20, 12, imports);
  writeTable(13, 0x400, 32, 4, delayImports);
  return file;
}

let appDir: string;
let moduleDir: string;

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), 'ssh-central-package-'));
  moduleDir = join(appDir, 'resources', 'app.asar.unpacked', 'node_modules', 'native');
  mkdirSync(moduleDir, { recursive: true });
});

afterEach(() => {
  rmSync(appDir, { recursive: true, force: true });
});

describe('readPeImports', () => {
  it('liest normale und verzoegerte Importe', () => {
    expect(readPeImports(makePe(['KERNEL32.dll', 'VCRUNTIME140.dll'], ['node.exe']))).toEqual({
      imports: ['kernel32.dll', 'vcruntime140.dll'],
      delayImports: ['node.exe'],
    });
  });

  it('liefert null fuer andere Formate (z.B. ELF)', () => {
    expect(readPeImports(Buffer.from('\x7fELF'.padEnd(256, '\0'), 'latin1'))).toBeNull();
  });
});

describe('findMissingWindowsDlls', () => {
  it('akzeptiert Windows-DLLs, API-Sets und den verzoegerten node.exe-Import', () => {
    const file = makePe(['KERNEL32.dll', 'api-ms-win-crt-heap-l1-1-0.dll'], ['node.exe']);
    writeFileSync(join(moduleDir, 'native.node'), file);
    expect(findMissingWindowsDlls(appDir)).toEqual([]);
  });

  it('meldet die nicht mitgelieferte Visual-C++-Laufzeit (Tresor liess sich nicht entsperren)', () => {
    writeFileSync(join(moduleDir, 'native.node'), makePe(['VCRUNTIME140.dll', 'VCRUNTIME140_1.dll']));
    const problems = findMissingWindowsDlls(appDir);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('vcruntime140.dll');
    expect(problems[1]).toContain('vcruntime140_1.dll');
  });

  it('zaehlt eine DLL nur neben dem Modul, nicht neben der EXE', () => {
    writeFileSync(join(moduleDir, 'native.node'), makePe(['VCRUNTIME140.dll']));
    writeFileSync(join(appDir, 'vcruntime140.dll'), '');
    expect(findMissingWindowsDlls(appDir)).toHaveLength(1);
    writeFileSync(join(moduleDir, 'vcruntime140.dll'), '');
    expect(findMissingWindowsDlls(appDir)).toEqual([]);
  });

  it('schlaegt fehl, wenn gar kein Windows-Modul im Paket liegt', () => {
    expect(findMissingWindowsDlls(appDir)).toHaveLength(1);
  });

  it('die echte Windows-Binary von argon2 braucht nur Windows selbst', () => {
    const argon2Dir = dirname(createRequire(import.meta.url).resolve('argon2'));
    cpSync(join(argon2Dir, 'prebuilds', 'win32-x64'), moduleDir, { recursive: true });
    expect(findMissingWindowsDlls(appDir)).toEqual([]);
  });
});
