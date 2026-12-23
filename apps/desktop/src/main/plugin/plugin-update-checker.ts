import type { PluginInfo, PluginUpdateStatus } from '@ssh-central/ipc-contracts';
import log from 'electron-log';
import { isNewerVersion } from '../services/release-checker.js';
import type { GitHubReleaseClient } from './github-releases.js';
import { PluginRemoteError } from './remote-error.js';

const MAX_PARALLEL_CHECKS = 4;

/** Fragt fuer alle installierten Plugins das neueste Release ab. */
export class PluginUpdateChecker {
  private running: Promise<PluginUpdateStatus[]> | null = null;

  constructor(
    private readonly listPlugins: () => PluginInfo[],
    private readonly releases: Pick<GitHubReleaseClient, 'release'>,
    private readonly isMisplaced: (name: string) => boolean = () => false,
  ) {}

  /** Gleichzeitige Aufrufe teilen sich eine Abfrage (das anonyme Rate-Limit ist knapp). */
  check(): Promise<PluginUpdateStatus[]> {
    this.running ??= this.checkAll().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async checkAll(): Promise<PluginUpdateStatus[]> {
    const plugins = this.listPlugins();
    const results: PluginUpdateStatus[] = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < plugins.length) {
        const index = next++;
        results[index] = await this.checkOne(plugins[index]!);
      }
    };
    await Promise.all(Array.from({ length: MAX_PARALLEL_CHECKS }, worker));
    return results;
  }

  private async checkOne({ name, version: current, repo }: PluginInfo): Promise<PluginUpdateStatus> {
    const status: PluginUpdateStatus = { name, current, repo, latest: null, available: false };
    if (!repo) return status;
    if (this.isMisplaced(name)) return { ...status, error: 'invalidPackage' };
    try {
      const { version: latest, releaseUrl } = await this.releases.release(repo);
      return { ...status, latest, releaseUrl, available: isNewerVersion(current, latest) };
    } catch (err) {
      const error = err instanceof PluginRemoteError ? err.code : 'unknown';
      log.warn(`[plugins] Update-Pruefung fuer "${name}" fehlgeschlagen: ${error}`);
      return { ...status, error };
    }
  }
}
