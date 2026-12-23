import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import log from 'electron-log';
import type { PluginInfo, PluginInstallPreview, PluginPrepareRequest } from '@ssh-central/ipc-contracts';
import { isNewerVersion } from '../services/release-checker.js';
import { selectAsset, sha256, type GitHubReleaseClient, type PluginRelease } from './github-releases.js';
import type { ValidatedManifest } from './plugin-manifest.js';
import { resolvePluginDir } from './plugin-id.js';
import { PluginLoadError, type InstalledPlugin, type PluginManager } from './plugin-manager.js';
import { entryExists } from './plugin-swap.js';
import { isSameRepo, parsePluginUrl } from './plugin-repo.js';
import { removePath } from './fs-retry.js';
import { PluginRemoteError } from './remote-error.js';
import { ZipLimitError } from './unzip.js';

export const TICKET_TTL_MS = 15 * 60 * 1000;

interface PendingInstall {
  kind: PluginPrepareRequest['kind'];
  name: string;
  version: string;
  repo: string;
  sha256: string;
  dir: string;
  /** Stand zum Zeitpunkt der Vorschau; hat er sich geaendert, gilt sie nicht mehr. */
  installed: InstalledPlugin | null;
  /** Ergaenzt den Timer, der im Ruhezustand des Rechners stehen bleibt. */
  expiresAt: number;
  expiry: NodeJS.Timeout;
}

/**
 * Installation und Update aus GitHub-Releases in zwei Schritten: `prepare` laedt und prueft ohne
 * Plugin-Code auszufuehren, `commit` installiert genau das gepruefte Paket.
 */
export class RemotePluginInstaller {
  private readonly pending = new Map<string, PendingInstall>();
  /** Plugins und Repos, fuer die gerade ein Vorgang laeuft. */
  private readonly busy = new Set<string>();

  constructor(
    private readonly plugins: PluginManager,
    private readonly releases: GitHubReleaseClient,
    private readonly pluginsDir: string,
  ) {}

  async prepare(request: PluginPrepareRequest): Promise<PluginInstallPreview> {
    if (request.kind === 'install') {
      const source = parsePluginUrl(request.url);
      if (!source) throw new PluginRemoteError('invalidUrl');
      return this.locked(`repo:${source.repo.toLowerCase()}`, async () => {
        const release = await this.releases.release(source.repo, source.tag);
        const { data, manifest } = await this.fetchPackage(release, null);
        return this.locked(manifest.name, () => this.stage('install', release, manifest, data));
      });
    }
    return this.locked(request.name, async () => {
      const installed = this.find(request.name);
      if (!installed?.repo) throw new PluginRemoteError('noSource');
      if (this.plugins.isMisplaced(installed.name)) throw new PluginRemoteError('invalidPackage');
      const release = await this.releases.release(installed.repo);
      if (!isNewerVersion(installed.version, release.version)) throw new PluginRemoteError('notNewer');
      const { data, manifest } = await this.fetchPackage(release, installed.name);
      return this.stage('update', release, manifest, data);
    });
  }

  async commit(ticket: string): Promise<PluginInfo[]> {
    const install = this.pending.get(ticket);
    if (!install || Date.now() > install.expiresAt) {
      await this.cancel(ticket);
      throw new PluginRemoteError('ticketExpired');
    }
    return this.locked(install.name, async () => {
      this.release(ticket);
      try {
        await this.plugins.installPackage(await readVerified(install), {
          approval: install.kind === 'install' ? 'grant' : 'extend',
          enable: install.kind === 'install',
          repo: install.repo,
          verify: (manifest, installed) => {
            if (manifest.name !== install.name || manifest.version !== install.version) {
              throw new PluginRemoteError('invalidPackage');
            }
            if (!isSameState(install.installed, installed)) throw new PluginRemoteError('ticketExpired');
          },
        });
      } catch (err) {
        throw err instanceof PluginLoadError ? new PluginRemoteError('loadFailed', { cause: err }) : err;
      } finally {
        await this.discard(install);
      }
      return this.plugins.list();
    });
  }

  async cancel(ticket: string): Promise<void> {
    const install = this.release(ticket);
    if (install) await this.discard(install);
  }

  private async fetchPackage(
    release: PluginRelease,
    expectedName: string | null,
  ): Promise<{ data: Buffer; manifest: ValidatedManifest }> {
    const data = await this.releases.download(release, selectAsset(release, expectedName));
    let manifest: ValidatedManifest;
    try {
      manifest = await this.plugins.inspectPackage(data);
    } catch (err) {
      throw new PluginRemoteError(err instanceof ZipLimitError ? 'tooLarge' : 'invalidPackage', { cause: err });
    }
    if (expectedName !== null && manifest.name !== expectedName) throw new PluginRemoteError('idMismatch');
    if (manifest.version !== release.version) throw new PluginRemoteError('versionMismatch');
    return { data, manifest };
  }

  private async stage(
    kind: PendingInstall['kind'],
    release: PluginRelease,
    manifest: ValidatedManifest,
    data: Buffer,
  ): Promise<PluginInstallPreview> {
    const { name, version } = manifest;
    const current = this.find(name);
    if (this.plugins.isMisplaced(name)) throw new PluginRemoteError('invalidPackage');
    if (kind === 'update') {
      // Waehrend des Downloads kann das Plugin entfernt oder per ZIP ersetzt worden sein.
      if (!current?.repo || !isSameRepo(current.repo, release.repo)) throw new PluginRemoteError('noSource');
      if (!isNewerVersion(current.version, version)) throw new PluginRemoteError('notNewer');
    }
    // Je Plugin gibt es nur eine offene Vorschau; eine neue ersetzt die alte.
    for (const [ticket, install] of this.pending) {
      if (install.name === name) await this.cancel(ticket);
    }

    const dir = join(this.pluginsDir, `.install-${randomUUID()}`);
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(packagePath(dir), data);
    } catch (err) {
      await removePath(dir).catch(() => {});
      throw err;
    }
    const ticket = randomUUID();
    const expiry = setTimeout(() => void this.cancel(ticket), TICKET_TTL_MS);
    expiry.unref();
    this.pending.set(ticket, {
      kind,
      name,
      version,
      repo: release.repo,
      sha256: sha256(data),
      dir,
      installed: current ?? null,
      expiresAt: Date.now() + TICKET_TTL_MS,
      expiry,
    });
    // Aus einer anderen oder unbekannten Quelle uebernimmt die Installation keine Rechte.
    const isSameSource = current?.repo && isSameRepo(current.repo, release.repo);
    const known = isSameSource ? current.requestedPermissions : [];
    return {
      ticket,
      name,
      version,
      description: manifest.description,
      currentVersion: current?.version ?? null,
      repo: release.repo,
      releaseUrl: release.releaseUrl,
      sizeBytes: data.length,
      requestedPermissions: manifest.requestedPermissions,
      addedPermissions: manifest.requestedPermissions.filter((permission) => !known.includes(permission)),
      replacesRepo: current?.repo && !isSameRepo(current.repo, release.repo) ? current.repo : null,
      // Ein Ordner ohne lesbares Manifest ist nicht gelistet, seine Daten uebernimmt der neue Code trotzdem.
      replacesUnknownSource: !current?.repo && (await entryExists(resolvePluginDir(this.pluginsDir, name))),
    };
  }

  private find(name: string): PluginInfo | undefined {
    return this.plugins.list().find((plugin) => plugin.name === name);
  }

  /** Entwertet ein Ticket. */
  private release(ticket: string): PendingInstall | undefined {
    const install = this.pending.get(ticket);
    if (install) {
      clearTimeout(install.expiry);
      this.pending.delete(ticket);
    }
    return install;
  }

  private async discard(install: PendingInstall): Promise<void> {
    await removePath(install.dir).catch((err) => log.warn('[plugins] Staging nicht entfernbar:', err));
  }

  private async locked<T>(key: string, task: () => Promise<T>): Promise<T> {
    if (this.busy.has(key)) throw new PluginRemoteError('busy');
    this.busy.add(key);
    try {
      return await task();
    } finally {
      this.busy.delete(key);
    }
  }
}

function packagePath(dir: string): string {
  return join(dir, 'package.zip');
}

/** Installiert wird aus dem Speicher: nach dieser Pruefung kann niemand mehr die Datei tauschen. */
async function readVerified(install: PendingInstall): Promise<Buffer> {
  const data = await fs.readFile(packagePath(install.dir)).catch(() => null);
  if (!data) throw new PluginRemoteError('ticketExpired');
  if (sha256(data) !== install.sha256) throw new PluginRemoteError('digestMismatch');
  return data;
}

function isSameState(expected: InstalledPlugin | null, actual: InstalledPlugin | null): boolean {
  if (!expected || !actual) return !expected && !actual;
  return (
    expected.version === actual.version &&
    expected.repo === actual.repo &&
    expected.approved === actual.approved &&
    expected.requestedPermissions.join() === actual.requestedPermissions.join()
  );
}
