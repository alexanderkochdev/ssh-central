// Berechnet die Versionsnummer fuer Develop-Pre-Releases.
//
// Basis ist die aktuelle Version aus package.json. Damit ein Develop-Build immer
// neuer ist als das aktuelle Stable, wird die Patch-Version um 1 erhoeht und ein
// Pre-Release-Suffix `-dev.<GITHUB_RUN_NUMBER>` angehaengt:
//   1.6.0      -> 1.6.1-dev.80
//   1.6.0-beta -> 1.6.1-dev.80  (vorhandener Suffix wird verworfen)
// Das Skript laeuft nur im CI-Runner und committet nichts.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const PACKAGE_FILES = ['package.json', 'apps/desktop/package.json'];

export function nextDevVersion(baseVersion, runNumber) {
  const raw = String(baseVersion ?? '').trim();
  const match = SEMVER_PATTERN.exec(raw);
  if (!match) {
    throw new Error(
      `Ungueltige Basisversion "${baseVersion}" - erwartet wird SemVer wie "1.6.0" (optional mit Pre-Release-Suffix).`,
    );
  }
  const rawRun = String(runNumber ?? '').trim();
  // Nur Ziffernfolgen sind gueltige Run-Nummern (keine Dezimalstellen, kein Vorzeichen); fuehrende
  // Nullen werden normalisiert, weil die Nummer als Zahl weiterverwendet wird.
  const run = /^\d+$/.test(rawRun) ? Number(rawRun) : Number.NaN;
  if (!Number.isSafeInteger(run) || run <= 0) {
    throw new Error(`Ungueltige Run-Nummer "${runNumber}" - erwartet wird eine positive Ganzzahl.`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]) + 1;
  return `${major}.${minor}.${patch}-dev.${run}`;
}

function writeDevelopVersion(version) {
  for (const file of PACKAGE_FILES) {
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    pkg.version = version;
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
  }
}

function runCli() {
  const runNumber = process.env.GITHUB_RUN_NUMBER;
  if (!runNumber) {
    throw new Error('GITHUB_RUN_NUMBER fehlt.');
  }
  const baseVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const version = nextDevVersion(baseVersion, runNumber);
  writeDevelopVersion(version);
  if (process.env.GITHUB_ENV) {
    appendFileSync(process.env.GITHUB_ENV, `DEVELOP_VERSION=${version}\n`);
  }
  console.log(`Develop version: ${version}`);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    runCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
