import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextDevVersion } from '../../../scripts/develop-version.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(here, '../../../scripts/develop-version.mjs');

let dir: string | undefined;

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

describe('nextDevVersion', () => {
  it('erhoeht die Patch-Version der Basis und haengt -dev.<run> an', () => {
    expect(nextDevVersion('1.6.0', 80)).toBe('1.6.1-dev.80');
    expect(nextDevVersion('1.6.0', '80')).toBe('1.6.1-dev.80');
  });

  it('normalisiert fuehrende Nullen der Run-Nummer', () => {
    expect(nextDevVersion('1.6.0', '080')).toBe('1.6.1-dev.80');
    expect(nextDevVersion('1.6.0', ' 80 ')).toBe('1.6.1-dev.80');
  });

  it('erhoeht nur die Patch-Stelle (1.9.9 -> 1.9.10)', () => {
    expect(nextDevVersion('1.9.9', 7)).toBe('1.9.10-dev.7');
  });

  it('verwirft einen vorhandenen Pre-Release-Suffix vor dem Patch-Bump', () => {
    expect(nextDevVersion('1.6.0-beta.1', 42)).toBe('1.6.1-dev.42');
    expect(nextDevVersion('1.6.0-dev.79', 80)).toBe('1.6.1-dev.80');
  });

  it('ist immer neuer als die Basis-Stable-Version', () => {
    const base = '1.6.0';
    const next = nextDevVersion(base, 1);
    const [baseMajor, baseMinor, basePatch] = base.split('.').map(Number);
    const [major, minor, patch] = next.split('-')[0]!.split('.').map(Number);
    expect([major, minor, patch]).toEqual([baseMajor, baseMinor, basePatch! + 1]);
  });

  it('wirft bei ungueltiger Basisversion eine klare Meldung', () => {
    for (const invalid of ['', 'abc', '1.6', '1.6.x', 'v1.6.0']) {
      expect(() => nextDevVersion(invalid, 1)).toThrow(/Ungueltige Basisversion/);
    }
  });

  it('wirft bei ungueltiger Run-Nummer', () => {
    expect(() => nextDevVersion('1.6.0', 0)).toThrow(/Run-Nummer/);
    expect(() => nextDevVersion('1.6.0', 'abc')).toThrow(/Run-Nummer/);
    expect(() => nextDevVersion('1.6.0', 1.5)).toThrow(/Run-Nummer/);
  });
});

describe('develop-version CLI', () => {
  async function createWorkspace(version: string): Promise<{ cwd: string; envFile: string }> {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-develop-version-'));
    await mkdir(join(dir, 'apps/desktop'), { recursive: true });
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'root', version }, null, 2));
    await writeFile(join(dir, 'apps/desktop/package.json'), JSON.stringify({ name: 'desktop', version }, null, 2));
    return { cwd: dir, envFile: join(dir, 'github-env') };
  }

  it('schreibt die Version in beide package.json und nach GITHUB_ENV', async () => {
    const { cwd, envFile } = await createWorkspace('1.6.0');
    await writeFile(envFile, '');

    const result = spawnSync(process.execPath, [scriptPath], {
      cwd,
      env: { ...process.env, GITHUB_RUN_NUMBER: '80', GITHUB_ENV: envFile },
      encoding: 'utf8',
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('1.6.1-dev.80');

    const rootPackage = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
    const desktopPackage = JSON.parse(await readFile(join(cwd, 'apps/desktop/package.json'), 'utf8'));
    expect(rootPackage.version).toBe('1.6.1-dev.80');
    expect(desktopPackage.version).toBe('1.6.1-dev.80');
    expect(await readFile(envFile, 'utf8')).toContain('DEVELOP_VERSION=1.6.1-dev.80');
  });

  it('beendet sich bei ungueltiger Version mit Exit-Code != 0', async () => {
    const { cwd, envFile } = await createWorkspace('kaputt');
    await writeFile(envFile, '');

    const result = spawnSync(process.execPath, [scriptPath], {
      cwd,
      env: { ...process.env, GITHUB_RUN_NUMBER: '80', GITHUB_ENV: envFile },
      encoding: 'utf8',
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Ungueltige Basisversion');
  });
});
