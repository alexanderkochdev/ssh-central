import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { load } from 'js-yaml';

/**
 * Regressionstests fuer die Packaging-/Release-Konfiguration.
 *
 * Diese Datei prueft KEINEN Laufzeit-Code, sondern die Kopplung zwischen drei Dateien, die
 * zwangsweise zusammenpassen muessen. Beide hier abgesicherten Faelle waren echte Bugs:
 *
 * 1. `directories.output` (electron-builder) und der Upload-Glob (CI) liefen auseinander:
 *    electron-builder schrieb nach `release/<version>/`, die CI suchte in `release/`.
 *    Folge: eine GitHub-Release OHNE Installer - und `if-no-files-found: warn` verschwieg es.
 * 2. `artifactName` enthielt `${productName}` ("SSH Central") MIT Leerzeichen. GitHub ersetzt
 *    Leerzeichen in Asset-Namen durch Punkte, electron-builder schreibt in `latest.yml` aber
 *    Bindestriche. Folge: Auto-Update laeuft in einen 404.
 *
 * Beide Fehler sind beim Bauen unsichtbar und fallen erst beim Release bzw. beim Endnutzer auf -
 * genau deshalb stehen sie hier.
 */

const desktopRoot = join(__dirname, '..');
const repoRoot = join(desktopRoot, '../..');

interface BuilderConfig {
  afterPack: string;
  directories: { output: string };
  win: { artifactName: string };
  linux: { artifactName: string };
  publish: { provider: string; owner: string; repo: string };
}

interface WorkflowStep {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}

interface WorkflowJob {
  if?: string;
  needs?: string | string[];
  permissions?: { contents?: string } | string;
  steps: WorkflowStep[];
}

interface Workflow {
  permissions?: { contents?: string } | string;
  jobs: Record<string, WorkflowJob>;
}

function readYaml<T>(...pathSegments: string[]): T {
  return load(readFileSync(join(...pathSegments), 'utf8')) as T;
}

const builder = readYaml<BuilderConfig>(desktopRoot, 'electron-builder.yml');
const workflow = readYaml<Workflow>(repoRoot, '.github/workflows/build.yml');

/** Der Schritt, der die Installer als Workflow-Artifact hochlaedt. */
const uploadStep = workflow.jobs.package!.steps.find((step) => step.uses?.startsWith('actions/upload-artifact'))!;
const uploadGlobs = (uploadStep.with!.path ?? '')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

describe('electron-builder-Konfiguration', () => {
  it('baut versionsspezifisch (verhindert EBUSY gegen ein altes win-unpacked)', () => {
    expect(builder.directories.output).toBe('release/${version}');
  });

  it('Artifact-Namen enthalten keine Leerzeichen (sonst 404 beim Auto-Update)', () => {
    for (const [platform, artifactName] of Object.entries({
      win: builder.win.artifactName,
      linux: builder.linux.artifactName,
    })) {
      expect(artifactName, `${platform}.artifactName darf kein Leerzeichen enthalten`).not.toMatch(/\s/);
      // ${productName} ist "SSH Central" - die Vorlage selbst ist leerzeichenfrei, das
      // Ergebnis aber nicht. Deshalb hier verboten.
      expect(artifactName, `${platform}.artifactName darf \${productName} nicht verwenden`).not.toContain(
        '${productName}',
      );
      expect(artifactName).toContain('${version}');
    }
  });

  it('veroeffentlicht gegen das echte Repo (Quelle fuer app-update.yml)', () => {
    const repositoryUrl = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).repository.url as string;
    expect(builder.publish.provider).toBe('github');
    expect(repositoryUrl).toContain(`${builder.publish.owner}/${builder.publish.repo}`);
  });
});

describe('CI-Upload passt zum electron-builder-Output', () => {
  /** Aus `release/${version}` folgt: die Artifacts liegen GENAU eine Ebene unter `release/`. */
  const expectedPrefix = 'apps/desktop/release/*/';

  it('jeder Upload-Glob greift auf der richtigen Ebene', () => {
    const outputDepth = builder.directories.output.split('/').length; // release/${version} -> 2
    expect(outputDepth).toBe(expectedPrefix.replace(/^apps\/desktop\//, '').split('/').length - 1);

    expect(uploadGlobs.length).toBeGreaterThan(0);
    for (const glob of uploadGlobs) {
      expect(glob.startsWith(expectedPrefix), `Glob "${glob}" liegt nicht in ${expectedPrefix}`).toBe(true);
      // Genau eine Verzeichnis-Ebene: alles Tiefere wuerde die internen Helfer aus
      // win-unpacked/ (elevate.exe, pagent.exe) mit in die Release ziehen.
      expect(glob.slice(expectedPrefix.length), `Glob "${glob}" greift zu tief`).not.toContain('/');
    }
  });

  it('laedt alle fuer das Auto-Update noetigen Dateien hoch', () => {
    const suffixes = uploadGlobs.map((glob) => glob.slice(expectedPrefix.length));
    // Installer
    expect(suffixes).toContain('*.exe');
    expect(suffixes).toContain('*.AppImage');
    expect(suffixes).toContain('*.deb');
    // Update-Metadaten - ohne diese findet electron-updater kein Update.
    // `latest*.yml` deckt latest.yml (Windows) UND latest-linux.yml (AppImage) ab.
    expect(suffixes).toContain('latest*.yml');
    expect(suffixes).toContain('*.blockmap');
  });

  it('schlaegt laut fehl, wenn nichts gebaut wurde (kein stilles "warn")', () => {
    expect(uploadStep.with!['if-no-files-found']).toBe('error');
  });
});

describe('Pruefung der gepackten App', () => {
  const isCheck = (step: WorkflowStep) => step.run?.includes('package:check') === true;

  it('haengt am Packen selbst und gilt damit fuer jeden Weg zum Installer', () => {
    expect(builder.afterPack).toBe('scripts/verify-package.mjs');
  });

  it('liefert die geprueften Binaries aus statt sie auf dem Runner neu zu bauen', () => {
    // @electron/rebuild baut jedes Modul mit `binding.gyp`; das Ergebnis haette Vorrang vor den Prebuilds.
    const argon2Dir = dirname(createRequire(import.meta.url).resolve('argon2'));
    expect(existsSync(join(argon2Dir, 'binding.gyp'))).toBe(false);
  });

  it('laeuft in Pull Requests auf allen Plattformen der Checks', () => {
    const step = workflow.jobs.build!.steps.find(isCheck);
    expect(step?.if).toBe("github.event_name == 'pull_request'");
  });

  it('laeuft im dev-Kanal, bevor die Pre-Release angelegt wird', () => {
    const steps = workflow.jobs['develop-release']!.steps;
    const check = steps.findIndex(isCheck);
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(steps.findIndex((step) => step.run?.includes('gh release create')));
  });
});

describe('Develop-Pre-Release', () => {
  const devJob = workflow.jobs['develop-release']!;
  const publishStep = devJob.steps.find((step) => step.run?.includes('electron-builder'))!;
  const versionStep = devJob.steps.find((step) => step.run?.includes('scripts/develop-version.mjs'))!;

  it('laeuft nur bei einem Push auf develop und erst nach den Checks', () => {
    expect(devJob.if).toContain("github.event_name == 'push'");
    expect(devJob.if).toContain('refs/heads/develop');
    expect(devJob.needs).toBe('build');
  });

  it('berechnet die Develop-Version ueber das testbare Skript', () => {
    expect(versionStep).toBeDefined();
    expect(versionStep.run?.trim()).toBe('node scripts/develop-version.mjs');
  });

  it('baut und veroeffentlicht im Kanal dev als Pre-Release', () => {
    expect(publishStep.run).toContain('--publish always');
    expect(publishStep.run).toContain('-c.publish.channel=dev');
    expect(publishStep.run).toContain('prerelease');
    expect(publishStep.run).toContain('-c.publish.releaseType=prerelease');
    // Tag-/Titel-/Notes-Vertrag mit dem App-Issue.
    expect(publishStep.run).toContain('Develop ${DEVELOP_VERSION}');
    expect(publishStep.run).toContain('GITHUB_SHA');
  });

  it('erzeugt die Notes einmal beim Anlegen, die zweite Plattform laesst sie stehen', () => {
    const [edit, create] = publishStep.run!.split('gh release create');
    expect(create).toContain('--generate-notes');
    expect(create).toContain('--notes-start-tag "${STABLE_TAG}"');
    expect(edit).not.toContain('--notes');
  });

  it('nutzt ausschliesslich GITHUB_TOKEN (keine neuen Secrets)', () => {
    expect(publishStep.env?.['GH_TOKEN']).toBe('${{ secrets.GITHUB_TOKEN }}');
  });

  describe('Aufraeumen alter Develop-Pre-Releases', () => {
    const pruneStep = devJob.steps.find((step) => step.run?.includes('gh release delete'))!;

    it('loescht alte Pre-Releases inklusive Tag und behaelt die neuesten 5', () => {
      expect(pruneStep).toBeDefined();
      expect(pruneStep.run).toContain('--cleanup-tag');
      expect(pruneStep.run).toContain('keep = 5');
      expect(pruneStep.run).toContain('.slice(keep)');
    });

    it('laesst Stable-Releases unangetastet (Tag-Muster UND prerelease == true)', () => {
      // Tag-Muster: nur `v<major>.<minor>.<patch>-dev.<run>`; `vX.Y.Z` passt nie darauf.
      expect(pruneStep.run).toContain('-dev\\.');
      expect(pruneStep.run).toContain('release.prerelease === true');
      expect(pruneStep.run).toContain('v*-dev.*');
      expect(pruneStep.run).toContain('--json isPrerelease');
    });

    it('laeuft nur einmal (Linux-Job) und nutzt GITHUB_TOKEN', () => {
      expect(pruneStep.if).toBe("matrix.os == 'ubuntu-latest'");
      expect(pruneStep.env?.['GH_TOKEN']).toBe('${{ secrets.GITHUB_TOKEN }}');
    });
  });
});

describe('Release-Berechtigungen', () => {
  it('contents: write steht nur in den Release-Jobs', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    const writeJobs = Object.entries(workflow.jobs)
      .filter(([, job]) => typeof job.permissions === 'object' && job.permissions.contents === 'write')
      .map(([name]) => name)
      .sort();
    expect(writeJobs).toEqual(['develop-release', 'release']);
  });
});

describe('Release-Job', () => {
  const releaseJob = workflow.jobs.release!;
  const downloadStep = releaseJob.steps.find((step) => step.uses?.startsWith('actions/download-artifact'))!;

  it('laeuft erst nach dem Packen', () => {
    expect(releaseJob.needs).toBe('package');
  });

  it('laedt genau die Artifacts, die der package-Job hochlaedt', () => {
    const uploadedName = uploadStep.with!.name!; // z.B. "ssh-central-${{ matrix.os }}"
    const pattern = downloadStep.with!.pattern!; // z.B. "ssh-central-*"
    const prefix = pattern.replace(/\*$/, '');

    expect(pattern.endsWith('*'), 'Download-Pattern muss ein Praefix-Glob sein').toBe(true);
    expect(
      uploadedName.startsWith(prefix),
      `Artifact-Name "${uploadedName}" passt nicht zu Pattern "${pattern}"`,
    ).toBe(true);
    // Coverage-Berichte heissen "coverage-<os>" und duerfen so NIE in der Release landen.
    expect('coverage-ubuntu-latest'.startsWith(prefix)).toBe(false);
  });
});


/**
 * Der Renderer darf GENAU EINMAL gebaut werden. Fehlt die Abhaengigkeit, kennt Turbo keine
 * Reihenfolge zwischen `renderer#build` und `desktop#build`; baute das Desktop-Paket den
 * Renderer dann selbst noch einmal, liefen zwei Vite-Builds parallel in dasselbe `dist/`.
 * Ergebnis: sporadisches "ENOENT ... .js.map" - gruen auf schnellen Rechnern mit warmem
 * Turbo-Cache, rot in der CI.
 */
describe('Renderer-Build-Reihenfolge (Race-Schutz)', () => {
  const desktopPkg = JSON.parse(readFileSync(join(desktopRoot, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  it('deklariert den Renderer als devDependency (erzeugt die Turbo-Kante)', () => {
    expect(desktopPkg.devDependencies?.['@ssh-central/renderer']).toBe('workspace:*');
    // Nur devDependency: electron-builder wuerde eine echte dependency in das asar packen.
    expect(desktopPkg.dependencies?.['@ssh-central/renderer']).toBeUndefined();
  });

  it('baut den Renderer nicht selbst noch einmal', () => {
    for (const [name, script] of Object.entries(desktopPkg.scripts)) {
      if (name === 'dev') {
        continue; // Der Dev-Server startet Vite bewusst direkt (kein Build in ein dist/).
      }
      expect(script, `Skript "${name}" darf den Renderer-Build nicht aufrufen`).not.toContain(
        '../renderer build',
      );
    }
  });

  it('die package-Skripte bauen nicht selbst (Reihenfolge kommt von Turbo)', () => {
    for (const name of ['package', 'package:win', 'package:linux']) {
      expect(desktopPkg.scripts[name], `"${name}" darf keinen eigenen Build starten`).not.toContain(
        'run build',
      );
      expect(desktopPkg.scripts[name]).toContain('--publish never');
    }
  });

  it('die Root-Skripte bauen vor dem Paketieren ueber Turbo', () => {
    const rootPkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    for (const name of ['package', 'package:win', 'package:linux']) {
      expect(rootPkg.scripts[name], `Root-"${name}" muss zuerst bauen`).toContain('turbo run build');
    }
  });
});
