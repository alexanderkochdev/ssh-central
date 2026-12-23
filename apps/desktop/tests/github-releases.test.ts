import { describe, expect, it } from 'vitest';
import {
  GitHubReleaseClient,
  MAX_DOWNLOAD_BYTES,
  selectAsset,
  type PluginRelease,
  type ReleaseAsset,
} from '../src/main/plugin/github-releases.js';
import type { HttpPort } from '../src/main/plugin/github-http.js';
import {
  API,
  CDN,
  fakeHttp,
  hasToken,
  releaseRoutes,
  type FakeResponse,
  type FakeRoute,
} from './helpers/fake-github.js';

const TOKEN = 'github_pat_geheim';
const zip = Buffer.alloc(5000, 7);
const LATEST = `${API}/repos/acme/demo/releases/latest`;

function client(routes: Record<string, FakeRoute>, token: string | null = null) {
  const { http, requests } = fakeHttp(routes);
  return { client: new GitHubReleaseClient(http, async () => token), requests };
}

async function fetchZip(target: GitHubReleaseClient): Promise<Buffer> {
  const release = await target.release('acme/demo');
  return target.download(release, selectAsset(release, 'demo'));
}

describe('Release abfragen', () => {
  it('laedt ein oeffentliches Paket ohne Token, auch wenn einer hinterlegt ist', async () => {
    const { client: target, requests } = client(releaseRoutes({ version: '1.2.0', zip }), TOKEN);
    expect(await fetchZip(target)).toEqual(zip);
    expect(requests.some(hasToken)).toBe(false);
  });

  it('versucht es bei 404 mit Token und sendet ihn nur an api.github.com', async () => {
    const { client: target, requests } = client(releaseRoutes({ version: '1.2.0', zip, token: TOKEN }), TOKEN);
    expect(await fetchZip(target)).toEqual(zip);
    expect(requests.map((request) => [new URL(request.url).host, hasToken(request)])).toEqual([
      ['api.github.com', false],
      ['api.github.com', true],
      ['api.github.com', true],
      ['release-assets.githubusercontent.com', false],
    ]);
  });

  it('liefert Version und eine selbst gebaute Release-URL', async () => {
    const routes = releaseRoutes({ version: '1.2.0', zip, release: { html_url: 'https://evil.com' } });
    const release = await client(routes).client.release('acme/demo', 'v1.2.0');
    expect(release).toMatchObject({
      version: '1.2.0',
      releaseUrl: 'https://github.com/acme/demo/releases/tag/v1.2.0',
      needsToken: false,
    });
  });

  it.each<[string, FakeResponse, string]>([
    ['Rate-Limit (403)', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }, 'rateLimited'],
    ['Rate-Limit (Retry-After)', { status: 403, headers: { 'retry-after': '60' } }, 'rateLimited'],
    ['Rate-Limit (429)', { status: 429 }, 'rateLimited'],
    ['403 ohne Limit', { status: 403, headers: { 'x-ratelimit-remaining': '12' } }, 'notFoundOrPrivate'],
    ['Serverfehler', { status: 502 }, 'network'],
    ['kein Repo', { status: 404 }, 'notFoundOrPrivate'],
    ['kein JSON', { bytes: Buffer.from('<html>') }, 'unknown'],
    ['falscher Typ', { json: [] }, 'unknown'],
    ['Tag kein String', { json: { tag_name: 5 } }, 'unknown'],
    ['Tag ohne Version', { json: { tag_name: 'nightly' } }, 'versionMismatch'],
    ['Pre-Release', { json: { tag_name: 'v2.0.0', prerelease: true } }, 'noRelease'],
    ['Pre-Release-Version', { json: { tag_name: 'v2.0.0-beta.1' } }, 'noRelease'],
    ['Entwurf', { json: { tag_name: 'v2.0.0', draft: true } }, 'noRelease'],
  ])('meldet %s', async (_label, response, code) => {
    await expect(client({ [LATEST]: response }).client.release('acme/demo')).rejects.toMatchObject({ code });
  });

  it('lehnt ein anderes als das angefragte Release ab', async () => {
    const routes = releaseRoutes({ version: '1.0.0', zip, release: { tag_name: 'v2.0.0' } });
    await expect(client(routes).client.release('acme/demo', 'v1.0.0')).rejects.toMatchObject({ code: 'unknown' });
  });

  it('unterscheidet fehlendes Release, fehlenden Zugriff und abgelehnten Token', async () => {
    const repo = `${API}/repos/acme/demo`;
    const onlyWithToken: FakeRoute = (request) => (hasToken(request) ? {} : { status: 404 });
    const badToken: FakeRoute = (request) => ({ status: hasToken(request) ? 401 : 404 });
    const cases: [Record<string, FakeRoute>, string | null, string][] = [
      [{ [repo]: { json: {} } }, null, 'noRelease'],
      [{ [repo]: { json: {} } }, TOKEN, 'noRelease'],
      [{ [repo]: onlyWithToken }, TOKEN, 'noRelease'],
      [{}, TOKEN, 'notFoundOrPrivate'],
      [{ [LATEST]: badToken }, TOKEN, 'tokenRejected'],
      [{ [LATEST]: badToken, [repo]: { json: {} } }, TOKEN, 'noRelease'],
      [{ [LATEST]: (r) => ({ status: hasToken(r) ? 403 : 404 }) }, TOKEN, 'tokenRejected'],
      [
        {
          [LATEST]: (r) => (hasToken(r) ? { status: 403, headers: { 'x-ratelimit-remaining': '0' } } : { status: 404 }),
        },
        TOKEN,
        'rateLimited',
      ],
    ];
    for (const [routes, token, code] of cases) {
      await expect(client(routes, token).client.release('acme/demo')).rejects.toMatchObject({ code });
    }
  });
});

describe('Weiterleitungen', () => {
  function redirecting(locations: string[]): Record<string, FakeRoute> {
    const routes = releaseRoutes({ version: '1.0.0', zip, token: TOKEN });
    let from = `${API}/repos/acme/demo/releases/assets/100`;
    for (const location of locations) {
      routes[from] = { status: 302, headers: { location } };
      from = new URL(location, from).href;
    }
    routes[from] = { bytes: zip };
    return routes;
  }

  it('gibt den Token nach dem Verlassen der API nie wieder heraus', async () => {
    const { client: target, requests } = client(
      redirecting([`${API}/moved`, 'https://github.com/x', `${API}/zurueck`, `${CDN}/ende`]),
      TOKEN,
    );
    expect(await fetchZip(target)).toEqual(zip);
    const carried = requests.filter(hasToken).map((request) => request.url);
    expect(carried.every((url) => new URL(url).host === 'api.github.com')).toBe(true);
    expect(carried).toContain(`${API}/moved`);
    expect(carried).not.toContain(`${API}/zurueck`);
  });

  it.each([
    'https://evil.com/x',
    'https://githubusercontent.com.evil.com/x',
    'https://evilgithubusercontent.com/x',
    'https://api.github.com.evil.com/x',
    'http://github.com/x',
    'https://github.com:8443/x',
    'https://user:pass@github.com/x',
    'file:///etc/passwd',
    'https://',
  ])('folgt nicht nach %s', async (location) => {
    const routes = releaseRoutes({ version: '1.0.0', zip, token: TOKEN });
    routes[`${API}/repos/acme/demo/releases/assets/100`] = { status: 302, headers: { location } };
    const { client: target, requests } = client(routes, TOKEN);
    await expect(fetchZip(target)).rejects.toMatchObject({ code: 'network' });
    expect(requests.at(-1)!.url).toBe(`${API}/repos/acme/demo/releases/assets/100`);
  });

  it('erlaubt hoechstens fuenf', async () => {
    const hops = (count: number) => Array.from({ length: count }, (_, index) => `${CDN}/${index}`);
    expect(await fetchZip(client(redirecting(hops(5)), TOKEN).client)).toEqual(zip);
    await expect(fetchZip(client(redirecting(hops(6)), TOKEN).client)).rejects.toMatchObject({ code: 'network' });
  });
});

describe('Download pruefen', () => {
  it.each<[string, Record<string, unknown>, string]>([
    ['falsche Pruefsumme', { digest: `sha256:${'0'.repeat(64)}` }, 'digestMismatch'],
    ['fehlende Pruefsumme', { digest: null }, 'digestMissing'],
    ['anderes Verfahren', { digest: `md5:${'0'.repeat(32)}` }, 'digestMissing'],
    ['zu gross laut API', { size: MAX_DOWNLOAD_BYTES + 1 }, 'tooLarge'],
  ])('lehnt ab: %s', async (_label, asset, code) => {
    const { client: target } = client(releaseRoutes({ version: '1.0.0', zip, asset }));
    await expect(fetchZip(target)).rejects.toMatchObject({ code });
  });

  it('bricht zu grosse Downloads ab, auch ohne ehrliche Groessenangabe', async () => {
    const routes = releaseRoutes({ version: '1.0.0', zip });
    const url = `${CDN}/acme/demo/100`;
    routes[url] = { headers: { 'content-length': String(MAX_DOWNLOAD_BYTES + 1) }, bytes: zip };
    await expect(fetchZip(client(routes).client)).rejects.toMatchObject({ code: 'tooLarge' });

    let sent = 0;
    async function* endless(): AsyncGenerator<Uint8Array> {
      const chunk = new Uint8Array(1024 * 1024);
      for (;;) {
        sent += 1;
        yield chunk;
      }
    }
    routes[url] = { headers: { 'content-length': '10' }, bytes: endless() };
    const { client: target, requests } = client(routes);
    await expect(fetchZip(target)).rejects.toMatchObject({ code: 'tooLarge' });
    expect(sent).toBe(51);
    expect(requests.at(-1)!.signal.aborted).toBe(true);
  });

  it('bricht ohne Daten nach der Leerlaufzeit ab', async () => {
    const stalled: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
    };
    const { http } = fakeHttp({ [LATEST]: { bytes: stalled } });
    const silent: HttpPort = () => new Promise(() => {});
    for (const port of [http, silent]) {
      const target = new GitHubReleaseClient(port, async () => null, 20);
      await expect(target.release('acme/demo')).rejects.toMatchObject({ code: 'network' });
    }
  });

  it('bricht auch stetig tropfende Downloads nach der Gesamtzeit ab', async () => {
    async function* dripping(): AsyncGenerator<Uint8Array> {
      for (let index = 0; index < 100; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        yield new Uint8Array(1);
      }
    }
    const routes = releaseRoutes({ version: '1.0.0', zip });
    routes[`${CDN}/acme/demo/100`] = { bytes: dripping() };
    const target = new GitHubReleaseClient(fakeHttp(routes).http, async () => null, 1000, 60);
    await expect(fetchZip(target)).rejects.toMatchObject({ code: 'network' });
  });

  it('meldet Verbindungsfehler als network', async () => {
    const target = new GitHubReleaseClient(
      async () => {
        throw new Error('ENOTFOUND');
      },
      async () => null,
    );
    await expect(target.release('acme/demo')).rejects.toMatchObject({ code: 'network' });
  });
});

describe('selectAsset', () => {
  const release = (...names: string[]): PluginRelease => ({
    repo: 'acme/demo',
    version: '1.0.0',
    releaseUrl: '',
    needsToken: false,
    assets: names.map((name, index): ReleaseAsset => ({ id: index + 1, name, size: 1, sha256: null })),
  });

  it('bevorzugt <plugin-id>-<version>.zip', () => {
    const found = selectAsset(release('source.zip', 'demo-1.0.0.zip', 'notes.txt'), 'demo');
    expect(found.name).toBe('demo-1.0.0.zip');
    expect(selectAsset(release('source.zip', 'demo-1.0.0.zip'), null).name).toBe('demo-1.0.0.zip');
  });

  it('nimmt sonst das einzige ZIP', () => {
    expect(selectAsset(release('plugin.ZIP', 'plugin.tar.gz'), 'demo').name).toBe('plugin.ZIP');
  });

  it('meldet fehlende und mehrdeutige Pakete', () => {
    expect(() => selectAsset(release('a.txt'), 'demo')).toThrow(expect.objectContaining({ code: 'noAsset' }));
    for (const id of ['demo', null]) {
      expect(() => selectAsset(release('a.zip', 'b.zip'), id)).toThrow(
        expect.objectContaining({ code: 'ambiguousAsset' }),
      );
    }
    expect(() => selectAsset(release('a-1.0.0.zip', 'b-1.0.0.zip'), null)).toThrow(
      expect.objectContaining({ code: 'ambiguousAsset' }),
    );
  });

  it('ignoriert unbrauchbare Asset-Eintraege der API', async () => {
    const routes = releaseRoutes({
      version: '1.0.0',
      zip,
      release: {
        assets: [
          null,
          { id: '1/../../x', name: 'demo-1.0.0.zip', size: 1 },
          { id: 1.5, name: 'demo-1.0.0.zip', size: 1 },
          { id: 2, name: 'demo-1.0.0.zip', size: 1, state: 'starter' },
        ],
      },
    });
    expect((await client(routes).client.release('acme/demo')).assets).toEqual([]);
  });
});
