import { PluginRemoteError } from './remote-error.js';

/**
 * HTTP-Zugriff auf GitHub mit selbst verfolgten Weiterleitungen: nur so laesst sich je Station
 * pruefen, wohin die Anfrage geht und ob sie den Token tragen darf.
 */
export interface HttpRequest {
  url: string;
  headers: Record<string, string>;
  signal: AbortSignal;
}

export interface HttpResponse {
  status: number;
  /** Namen in Kleinschreibung. */
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
}

/** Darf Weiterleitungen NICHT selbst verfolgen. */
export type HttpPort = (request: HttpRequest) => Promise<HttpResponse>;

export interface GitHubRequest {
  url: string;
  accept: string;
  token: string | null;
  maxBytes: number;
}

export interface GitHubResponse {
  status: number;
  headers: Record<string, string>;
  /** Nur bei Status 200 gelesen, sonst leer. */
  body: Buffer;
}

const API_HOST = 'api.github.com';
const MAX_REDIRECTS = 5;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
export const IDLE_TIMEOUT_MS = 60_000;
/** Obergrenze fuer eine ganze Anfrage samt Weiterleitungen, auch wenn stetig Daten tropfen. */
export const TOTAL_TIMEOUT_MS = 10 * 60_000;

export async function requestGitHub(
  http: HttpPort,
  request: GitHubRequest,
  idleTimeoutMs = IDLE_TIMEOUT_MS,
  totalTimeoutMs = TOTAL_TIMEOUT_MS,
): Promise<GitHubResponse> {
  const deadline = Date.now() + totalTimeoutMs;
  const guard: TimeoutGuard = (work) => withTimeout(work, Math.min(idleTimeoutMs, deadline - Date.now()));
  let url = allowedUrl(request.url);
  let token = request.token;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    // Einmal ausserhalb der API verfaellt der Token, auch wenn ein Ziel dorthin zurueckfuehrt.
    if (url.host !== API_HOST) token = null;
    const controller = new AbortController();
    try {
      const response = await guard(
        http({ url: url.href, headers: headersFor(request.accept, token), signal: controller.signal }),
      );
      if (!REDIRECT_STATUS.has(response.status)) {
        const body = response.status === 200 ? await readBody(response, request.maxBytes, guard) : Buffer.alloc(0);
        return { status: response.status, headers: response.headers, body };
      }
      url = allowedUrl(response.headers.location ?? '', url);
    } catch (err) {
      throw err instanceof PluginRemoteError ? err : new PluginRemoteError('network', { cause: err });
    } finally {
      controller.abort();
    }
  }
  throw new PluginRemoteError('network');
}

function headersFor(accept: string, token: string | null): Record<string, string> {
  return {
    Accept: accept,
    'User-Agent': 'ssh-central-plugin-client',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function allowedUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new PluginRemoteError('network');
  }
  const isAllowedHost =
    url.host === API_HOST || url.host === 'github.com' || url.host.endsWith('.githubusercontent.com');
  if (url.protocol !== 'https:' || !isAllowedHost || url.username !== '' || url.password !== '') {
    throw new PluginRemoteError('network');
  }
  return url;
}

async function readBody(response: HttpResponse, maxBytes: number, guard: TimeoutGuard): Promise<Buffer> {
  if (Number(response.headers['content-length'] ?? 0) > maxBytes) {
    throw new PluginRemoteError('tooLarge');
  }
  const chunks: Uint8Array[] = [];
  let received = 0;
  const iterator = response.body[Symbol.asyncIterator]();
  for (;;) {
    const next = await guard(iterator.next());
    if (next.done) return Buffer.concat(chunks, received);
    received += next.value.byteLength;
    if (received > maxBytes) throw new PluginRemoteError('tooLarge');
    chunks.push(next.value);
  }
}

type TimeoutGuard = <T>(work: Promise<T>) => Promise<T>;

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  // Nach dem Timeout kann der Abbruch noch eine Ablehnung ausloesen, auf die niemand mehr wartet.
  work.catch(() => {});
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new PluginRemoteError('network')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
