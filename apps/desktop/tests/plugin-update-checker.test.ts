import { describe, expect, it, vi } from 'vitest';
import type { PluginInfo } from '@ssh-central/ipc-contracts';
import type { PluginRelease } from '../src/main/plugin/github-releases.js';
import { PluginUpdateChecker } from '../src/main/plugin/plugin-update-checker.js';
import { PluginRemoteError } from '../src/main/plugin/remote-error.js';

const plugin = (name: string, version: string, repo: string | null): PluginInfo => ({
  name,
  version,
  enabled: true,
  tabs: [],
  hasUi: false,
  permissions: [],
  requestedPermissions: [],
  approved: true,
  options: { autoApprovePermissions: false },
  repo,
});

const release = (repo: string, version: string): PluginRelease => ({
  repo,
  version,
  releaseUrl: `https://github.com/${repo}`,
  assets: [],
  needsToken: false,
});

describe('PluginUpdateChecker', () => {
  it('prueft alle Plugins; ein Fehler betrifft nur das eigene Plugin', async () => {
    const plugins = [
      plugin('alt', '1.0.0', 'a/alt'),
      plugin('aktuell', '2.0.0', 'a/aktuell'),
      plugin('ohne-quelle', '1.0.0', null),
      plugin('gesperrt', '1.0.0', 'a/gesperrt'),
      plugin('absturz', '1.0.0', 'a/absturz'),
    ];
    const checker = new PluginUpdateChecker(() => plugins, {
      release: async (repo) => {
        if (repo === 'a/gesperrt') throw new PluginRemoteError('tokenRejected');
        if (repo === 'a/absturz') throw new TypeError('kaputt');
        return release(repo, '2.0.0');
      },
    });

    expect(await checker.check()).toEqual([
      {
        name: 'alt',
        current: '1.0.0',
        repo: 'a/alt',
        latest: '2.0.0',
        available: true,
        releaseUrl: 'https://github.com/a/alt',
      },
      {
        name: 'aktuell',
        current: '2.0.0',
        repo: 'a/aktuell',
        latest: '2.0.0',
        available: false,
        releaseUrl: 'https://github.com/a/aktuell',
      },
      { name: 'ohne-quelle', current: '1.0.0', repo: null, latest: null, available: false },
      {
        name: 'gesperrt',
        current: '1.0.0',
        repo: 'a/gesperrt',
        latest: null,
        available: false,
        error: 'tokenRejected',
      },
      { name: 'absturz', current: '1.0.0', repo: 'a/absturz', latest: null, available: false, error: 'unknown' },
    ]);
  });

  it('bietet kein Update an, wenn der Ordner nicht der ID entspricht', async () => {
    const request = vi.fn(async (repo: string) => release(repo, '2.0.0'));
    const checker = new PluginUpdateChecker(
      () => [plugin('demo', '1.0.0', 'a/demo')],
      { release: request },
      () => true,
    );
    expect(await checker.check()).toMatchObject([{ available: false, latest: null, error: 'invalidPackage' }]);
    expect(request).not.toHaveBeenCalled();
  });

  it('begrenzt die Parallelitaet und teilt gleichzeitige Aufrufe', async () => {
    const plugins = Array.from({ length: 12 }, (_, index) => plugin(`p${index}`, '1.0.0', `a/p${index}`));
    let active = 0;
    let peak = 0;
    const request = vi.fn(async (repo: string) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
      return release(repo, '1.0.0');
    });
    const checker = new PluginUpdateChecker(() => plugins, { release: request });

    const [first, second] = await Promise.all([checker.check(), checker.check()]);
    expect(first).toBe(second);
    expect(first).toHaveLength(12);
    expect(request).toHaveBeenCalledTimes(12);
    expect(peak).toBe(4);
    await checker.check();
    expect(request).toHaveBeenCalledTimes(24);
  });
});
