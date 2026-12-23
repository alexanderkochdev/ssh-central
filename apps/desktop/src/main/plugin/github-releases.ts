import { createHash } from 'node:crypto';
import type { PluginRemoteErrorCode } from '@ssh-central/ipc-contracts';
import { parseVersion } from '../services/release-checker.js';
import { IDLE_TIMEOUT_MS, TOTAL_TIMEOUT_MS, requestGitHub, type GitHubResponse, type HttpPort } from './github-http.js';
import { isValidPluginId } from './plugin-id.js';
import { PluginRemoteError } from './remote-error.js';

export interface ReleaseAsset {
  id: number;
  name: string;
  size: number;
  /** SHA-256 in Hex oder `null`, wenn GitHub keine Pruefsumme liefert. */
  sha256: string | null;
}

export interface PluginRelease {
  repo: string;
  /** Tag ohne fuehrendes `v`. */
  version: string;
  releaseUrl: string;
  assets: ReleaseAsset[];
  /** true, wenn das Repo nur mit Token lesbar war (gilt dann auch fuer den Download). */
  needsToken: boolean;
}

export type TokenReader = () => Promise<string | null>;

export const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const MAX_JSON_BYTES = 5 * 1024 * 1024;
const API = 'https://api.github.com';

/** Liest Releases und Pakete eines Plugin-Repos. Alle API-Antworten gelten als unvertrauenswuerdig. */
export class GitHubReleaseClient {
  constructor(
    private readonly http: HttpPort,
    private readonly readToken: TokenReader,
    private readonly idleTimeoutMs = IDLE_TIMEOUT_MS,
    private readonly totalTimeoutMs = TOTAL_TIMEOUT_MS,
  ) {}

  /** Neuestes stabiles Release oder das Release zu einem ausdruecklich genannten Tag. */
  async release(repo: string, tag: string | null = null): Promise<PluginRelease> {
    const path = tag === null ? 'latest' : `tags/${encodeURIComponent(tag)}`;
    const { response, needsToken } = await this.getJson(repo, `/repos/${repo}/releases/${path}`);
    return toRelease(repo, tag, parseJson(response.body), needsToken);
  }

  /** Laedt das Paket und prueft es gegen die von GitHub gemeldete Pruefsumme. */
  async download(release: PluginRelease, asset: ReleaseAsset): Promise<Buffer> {
    if (asset.size > MAX_DOWNLOAD_BYTES) throw new PluginRemoteError('tooLarge');
    if (!asset.sha256) throw new PluginRemoteError('digestMissing');
    const response = await this.send(
      `/repos/${release.repo}/releases/assets/${asset.id}`,
      'application/octet-stream',
      release.needsToken ? await this.readToken() : null,
      MAX_DOWNLOAD_BYTES,
    );
    if (response.status !== 200) throw new PluginRemoteError(errorFor(response, release.needsToken));
    if (sha256(response.body) !== asset.sha256) throw new PluginRemoteError('digestMismatch');
    return response.body;
  }

  private async getJson(repo: string, path: string): Promise<{ response: GitHubResponse; needsToken: boolean }> {
    const anonymous = await this.sendJson(path, null);
    if (anonymous.status === 200) return { response: anonymous, needsToken: false };
    if (anonymous.status !== 401 && anonymous.status !== 404) {
      throw new PluginRemoteError(errorFor(anonymous, false));
    }
    const token = await this.readToken();
    if (token) {
      const authorized = await this.sendJson(path, token);
      if (authorized.status === 200) return { response: authorized, needsToken: true };
      const code = errorFor(authorized, true);
      if (code !== 'notFoundOrPrivate' && code !== 'tokenRejected') throw new PluginRemoteError(code);
      // 404 heisst auch "noch kein Release": das trennt nur ein Blick auf das Repo selbst.
      const isVisible =
        (await this.isRepoVisible(repo, null)) || (code !== 'tokenRejected' && (await this.isRepoVisible(repo, token)));
      throw new PluginRemoteError(isVisible ? 'noRelease' : code);
    }
    throw new PluginRemoteError((await this.isRepoVisible(repo, null)) ? 'noRelease' : 'notFoundOrPrivate');
  }

  private async isRepoVisible(repo: string, token: string | null): Promise<boolean> {
    return (await this.sendJson(`/repos/${repo}`, token)).status === 200;
  }

  private sendJson(path: string, token: string | null): Promise<GitHubResponse> {
    return this.send(path, 'application/vnd.github+json', token, MAX_JSON_BYTES);
  }

  private send(path: string, accept: string, token: string | null, maxBytes: number): Promise<GitHubResponse> {
    return requestGitHub(
      this.http,
      { url: `${API}${path}`, accept, token, maxBytes },
      this.idleTimeoutMs,
      this.totalTimeoutMs,
    );
  }
}

/**
 * Waehlt das Paket: `<plugin-id>-<version>.zip`, sonst das einzige ZIP. Bei einer
 * Neuinstallation ist die ID noch unbekannt, dann genuegt eine beliebige gueltige.
 */
export function selectAsset(release: PluginRelease, pluginId: string | null): ReleaseAsset {
  const zips = release.assets.filter((asset) => /\.zip$/i.test(asset.name));
  const suffix = `-${release.version}.zip`;
  const exact = zips.filter(({ name }) =>
    pluginId === null
      ? name.endsWith(suffix) && isValidPluginId(name.slice(0, -suffix.length))
      : name === `${pluginId}${suffix}`,
  );
  const candidates = exact.length > 0 ? exact : zips;
  if (candidates.length === 0) throw new PluginRemoteError('noAsset');
  if (candidates.length > 1) throw new PluginRemoteError('ambiguousAsset');
  return candidates[0]!;
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function errorFor(response: GitHubResponse, withToken: boolean): PluginRemoteErrorCode {
  const { status, headers } = response;
  const isExhausted = headers['x-ratelimit-remaining'] === '0' || headers['retry-after'] !== undefined;
  if (status === 429 || (status === 403 && isExhausted)) return 'rateLimited';
  if (withToken && (status === 401 || status === 403)) return 'tokenRejected';
  if (status === 401 || status === 403 || status === 404) return 'notFoundOrPrivate';
  return status >= 500 ? 'network' : 'unknown';
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw new PluginRemoteError('unknown');
  }
}

function toRelease(repo: string, requestedTag: string | null, raw: unknown, needsToken: boolean): PluginRelease {
  const { tag_name: tag, draft, prerelease, assets } = asRecord(raw);
  if (typeof tag !== 'string' || (requestedTag !== null && tag !== requestedTag)) {
    throw new PluginRemoteError('unknown');
  }
  const parsed = parseVersion(tag);
  if (draft === true || prerelease === true || (parsed && parsed.prerelease !== null)) {
    throw new PluginRemoteError('noRelease');
  }
  if (!parsed) throw new PluginRemoteError('versionMismatch');
  return {
    repo,
    version: tag.replace(/^v/, ''),
    releaseUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
    assets: (Array.isArray(assets) ? assets : []).map(toAsset).filter((asset) => asset !== null),
    needsToken,
  };
}

function toAsset(raw: unknown): ReleaseAsset | null {
  const { id, name, size, state, digest } = asRecord(raw);
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || typeof name !== 'string') return null;
  if (typeof size !== 'number' || (state !== undefined && state !== 'uploaded')) return null;
  const hash = typeof digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(digest)?.[1] : undefined;
  return { id, name, size, sha256: hash?.toLowerCase() ?? null };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}
