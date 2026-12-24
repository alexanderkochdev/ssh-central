/**
 * Prueft die GEPACKTE App, bevor electron-builder daraus Installer baut (`afterPack`-Hook in
 * `electron-builder.yml`). Schlaegt etwas fehl, bricht das Packen ab und nichts wird veroeffentlicht.
 *
 * 1. Windows: Jede DLL, die ein mitgeliefertes `.node`-Modul importiert, gehoert zu Windows oder liegt
 *    NEBEN dem Modul. Der Ordner der EXE zaehlt nicht: Node laedt Module mit
 *    `LOAD_WITH_ALTERED_SEARCH_PATH`, Windows sucht dann im Ordner des Moduls statt in dem der EXE.
 *    Die Pruefung liest nur die Dateien und haengt deshalb nicht davon ab, was auf dem Rechner
 *    installiert ist (CI-Runner bringen die Visual-C++-Laufzeit mit, Nutzer-PCs nicht unbedingt).
 * 2. Das mitgelieferte Electron laedt Argon2 aus dem Paket und berechnet einen bekannten Hash.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Bestandteile jeder unterstuetzten Windows-Version (10/11). Bewusst ohne `vcruntime*`/`msvcp*`. */
const WINDOWS_SYSTEM_DLLS = new Set([
  'advapi32.dll',
  'bcrypt.dll',
  'bcryptprimitives.dll',
  'crypt32.dll',
  'gdi32.dll',
  'iphlpapi.dll',
  'kernel32.dll',
  'ncrypt.dll',
  'ntdll.dll',
  'ole32.dll',
  'oleaut32.dll',
  'psapi.dll',
  'rpcrt4.dll',
  'secur32.dll',
  'shell32.dll',
  'shlwapi.dll',
  'ucrtbase.dll',
  'user32.dll',
  'userenv.dll',
  'version.dll',
  'winmm.dll',
  'ws2_32.dll',
]);

/** API-Sets (`api-ms-win-*`, inkl. Universal CRT) loest Windows 10/11 selbst auf. */
const WINDOWS_API_SET = /^(api|ext)-ms-win-/;

/** `node-gyp` biegt den verzoegerten Import `node.exe` auf die laufende EXE um. */
const HOST_EXECUTABLE = 'node.exe';

const IMPORT_DIRECTORY = 1;
const DELAY_IMPORT_DIRECTORY = 13;

/** Liest die (verzoegert) importierten DLL-Namen aus einer PE-Datei; `null`, wenn es keine ist. */
export function readPeImports(file) {
  if (file.length < 0x40 || file.toString('latin1', 0, 2) !== 'MZ') {
    return null;
  }
  const peOffset = file.readUInt32LE(0x3c);
  if (peOffset + 24 > file.length || file.toString('latin1', peOffset, peOffset + 4) !== 'PE\0\0') {
    return null;
  }
  const sectionCount = file.readUInt16LE(peOffset + 6);
  const optionalHeader = peOffset + 24;
  const sectionTable = optionalHeader + file.readUInt16LE(peOffset + 20);
  const isPe32Plus = file.readUInt16LE(optionalHeader) === 0x20b;
  const directories = optionalHeader + (isPe32Plus ? 112 : 96);
  const directoryCount = file.readUInt32LE(directories - 4);

  const toFileOffset = (address) => {
    for (let index = 0; index < sectionCount; index += 1) {
      const section = sectionTable + index * 40;
      const start = file.readUInt32LE(section + 12);
      const rawSize = file.readUInt32LE(section + 16);
      if (address >= start && address < start + rawSize) {
        return address - start + file.readUInt32LE(section + 20);
      }
    }
    throw new Error(`Ungueltige PE-Datei: Adresse 0x${address.toString(16)} liegt in keiner Sektion.`);
  };
  const readNames = (directory, entrySize, nameOffset) => {
    const address = directory < directoryCount ? file.readUInt32LE(directories + directory * 8) : 0;
    const names = [];
    if (address === 0) {
      return names;
    }
    for (let entry = toFileOffset(address); ; entry += entrySize) {
      const nameAddress = file.readUInt32LE(entry + nameOffset);
      if (nameAddress === 0) {
        return names;
      }
      const start = toFileOffset(nameAddress);
      names.push(file.toString('latin1', start, file.indexOf(0, start)).toLowerCase());
    }
  };
  return {
    imports: readNames(IMPORT_DIRECTORY, 20, 12),
    delayImports: readNames(DELAY_IMPORT_DIRECTORY, 32, 4),
  };
}

function listFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Liefert je fehlender DLL eine Meldung. Leeres Array: alle Windows-Module sind ladbar. */
export function findMissingWindowsDlls(appDir) {
  const files = listFiles(appDir);
  const shipped = new Set(files.map((file) => file.toLowerCase()));
  const problems = [];
  let checked = 0;
  for (const file of files.filter((candidate) => candidate.toLowerCase().endsWith('.node'))) {
    const parsed = readPeImports(readFileSync(file));
    if (!parsed) {
      continue;
    }
    checked += 1;
    const isAvailable = (dll) =>
      WINDOWS_SYSTEM_DLLS.has(dll) || WINDOWS_API_SET.test(dll) || shipped.has(join(dirname(file), dll).toLowerCase());
    const missing = [
      ...parsed.imports.filter((dll) => !isAvailable(dll)),
      ...parsed.delayImports.filter((dll) => dll !== HOST_EXECUTABLE && !isAvailable(dll)),
    ];
    for (const dll of missing) {
      problems.push(`${relative(appDir, file)} braucht ${dll}: weder Teil von Windows noch neben dem Modul.`);
    }
  }
  if (checked === 0) {
    problems.push(`Kein Windows-Modul (.node) unter ${appDir} gefunden.`);
  }
  return problems;
}

/** Berechnet mit dem Electron aus dem Paket einen Argon2id-Hash (Referenzvektor aus phc-winner-argon2). */
const ARGON2_PROBE = `
  const load = require('node:module').createRequire(process.resourcesPath + '/app.asar/package.json');
  load('argon2')
    .hash(Buffer.from('password'), {
      raw: true, type: 2, version: 0x13, memoryCost: 65536, timeCost: 2, parallelism: 1, hashLength: 32,
      salt: Buffer.from('somesalt'),
    })
    .then((hash) => process.stdout.write(hash.toString('hex')));
`;
const ARGON2_EXPECTED = '09316115d5cf24ed5a15a31a3ba326e5cf32edc24702987c02b6566f61913cf7';

export function assertArgon2Runs(executable) {
  const result = spawnSync(executable, ['-e', ARGON2_PROBE], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 60_000,
  });
  if (result.status !== 0 || result.stdout.trim() !== ARGON2_EXPECTED) {
    const details = result.error?.message ?? (result.stderr || result.stdout);
    throw new Error(`Argon2 laeuft nicht in der gepackten App (${basename(executable)}):\n${details}`);
  }
}

/** Hook fuer electron-builder. */
export default function verifyPackage({ appOutDir, electronPlatformName, packager }) {
  const isWindows = electronPlatformName === 'win32';
  if (isWindows) {
    const problems = findMissingWindowsDlls(appOutDir);
    if (problems.length > 0) {
      throw new Error(`Gepackte App ist nicht lauffaehig:\n- ${problems.join('\n- ')}`);
    }
    console.log('  - verify-package: alle DLL-Importe der nativen Module sind abgedeckt');
  }
  if (electronPlatformName !== process.platform) {
    console.log('  - verify-package: Argon2-Probelauf uebersprungen (Paket fuer eine andere Plattform)');
    return;
  }
  const executable = isWindows ? `${packager.appInfo.productFilename}.exe` : packager.executableName;
  assertArgon2Runs(join(appOutDir, executable));
  console.log('  - verify-package: Argon2 laeuft in der gepackten App');
}

// Direktaufruf fuer ein bereits entpacktes Windows-Paket: node scripts/verify-package.mjs <Ordner>
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = findMissingWindowsDlls(process.argv[2] ?? '.');
  console.log(problems.length > 0 ? problems.join('\n') : 'OK');
  process.exitCode = problems.length > 0 ? 1 : 0;
}
