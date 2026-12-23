import type { HttpPort, HttpRequest } from '../../src/main/plugin/github-http.js';
import { sha256 } from '../../src/main/plugin/github-releases.js';

export interface FakeResponse {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  bytes?: Uint8Array | AsyncIterable<Uint8Array>;
}

export type FakeRoute = FakeResponse | ((request: HttpRequest) => FakeResponse);

/** Skriptbarer HTTP-Port: beantwortet exakte URLs, alles andere mit 404, und protokolliert Anfragen. */
export function fakeHttp(routes: Record<string, FakeRoute>): { http: HttpPort; requests: HttpRequest[] } {
  const requests: HttpRequest[] = [];
  const http: HttpPort = async (request) => {
    requests.push(request);
    const route = routes[request.url] ?? { status: 404 };
    const { status = 200, headers = {}, json, bytes } = typeof route === 'function' ? route(request) : route;
    const body = json === undefined ? (bytes ?? new Uint8Array()) : Buffer.from(JSON.stringify(json));
    return { status, headers, body: body instanceof Uint8Array ? chunked(body) : body };
  };
  return { http, requests };
}

async function* chunked(data: Uint8Array): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < data.length; offset += 1024) {
    yield data.subarray(offset, offset + 1024);
  }
}

export function hasToken(request: HttpRequest): boolean {
  return Object.keys(request.headers).some((name) => name.toLowerCase() === 'authorization');
}

export const API = 'https://api.github.com';
export const CDN = 'https://release-assets.githubusercontent.com';

export interface FakeReleaseOptions {
  repo?: string;
  version: string;
  zip: Buffer;
  /** Repo ist nur mit diesem Token sichtbar. */
  token?: string;
  release?: Record<string, unknown>;
  asset?: Record<string, unknown>;
}

/** Routen fuer ein Repo mit genau einem Release und einem ZIP, das vom CDN ausgeliefert wird. */
export function releaseRoutes(options: FakeReleaseOptions): Record<string, FakeRoute> {
  const { repo = 'acme/demo', version, zip, token } = options;
  const id = Number(version.replace(/\D/g, '')) || 1;
  const release = {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    assets: [
      {
        id,
        name: `${repo.split('/')[1]}-${version}.zip`,
        size: zip.length,
        state: 'uploaded',
        digest: `sha256:${sha256(zip)}`,
        ...options.asset,
      },
    ],
    ...options.release,
  };
  const guard =
    (response: FakeResponse): FakeRoute =>
    (request) =>
      !token || request.headers.Authorization === `Bearer ${token}`
        ? response
        : { status: hasToken(request) ? 401 : 404 };
  return {
    [`${API}/repos/${repo}`]: guard({ json: {} }),
    [`${API}/repos/${repo}/releases/latest`]: guard({ json: release }),
    [`${API}/repos/${repo}/releases/tags/v${version}`]: guard({ json: release }),
    [`${API}/repos/${repo}/releases/assets/${id}`]: guard({
      status: 302,
      headers: { location: `${CDN}/${repo}/${id}` },
    }),
    [`${CDN}/${repo}/${id}`]: { bytes: zip },
  };
}
