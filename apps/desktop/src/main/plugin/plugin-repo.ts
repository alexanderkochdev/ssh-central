/**
 * Repo-Angaben kommen aus der Zwischenablage, aus Manifesten und aus `sources.json`. Geprueft
 * wird der Rohtext gegen ein festes Muster, bevor irgendein URL-Parser ihn umschreiben kann.
 */
export interface PluginRepoReference {
  /** `owner/repo` in der Schreibweise der Eingabe. */
  repo: string;
  /** Nur gesetzt, wenn der Link ausdruecklich ein Release nennt. */
  tag: string | null;
}

const MAX_INPUT_LENGTH = 500;
const OWNER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const TAG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,127}$/;
const GITHUB_PREFIX = /^https:\/\/github\.com\//i;

/** Prueft `owner/repo` und liefert es ohne `.git`-Endung, sonst `null`. */
export function parseRepoSlug(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_INPUT_LENGTH) return null;
  const [owner = '', rawRepo = '', ...rest] = value.split('/');
  const repo = rawRepo.replace(/\.git$/i, '');
  if (rest.length > 0 || !OWNER_PATTERN.test(owner) || !REPO_PATTERN.test(repo) || /^\.+$/.test(repo)) {
    return null;
  }
  return `${owner}/${repo}`;
}

/** Wertet einen eingegebenen GitHub-Link oder `owner/repo` aus; alles andere ergibt `null`. */
export function parsePluginUrl(value: unknown): PluginRepoReference | null {
  if (typeof value !== 'string' || value.length > MAX_INPUT_LENGTH) return null;
  const input = value.trim();
  // Nur druckbares ASCII, keine Backslashes (URL-Parser machen daraus Slashes).
  if (!/^[\x21-\x7e]+$/.test(input) || input.includes('\\')) return null;
  if (!GITHUB_PREFIX.test(input)) {
    const repo = parseRepoSlug(input);
    return repo ? { repo, tag: null } : null;
  }
  const path = input.replace(GITHUB_PREFIX, '').replace(/[?#].*$/, '');
  const segments = path.replace(/\/$/, '').split('/');
  if (segments.some((segment) => isUnsafeSegment(segment))) return null;
  const repo = parseRepoSlug(segments.slice(0, 2).join('/'));
  if (!repo) return null;
  return parseTarget(repo, segments.slice(2));
}

function parseTarget(repo: string, rest: string[]): PluginRepoReference | null {
  const [section, kind, tag] = rest;
  if (section === undefined || (section === 'tree' && rest.length > 1)) return { repo, tag: null };
  if (section !== 'releases') return null;
  if (rest.length === 1 || (kind === 'latest' && rest.length === 2)) return { repo, tag: null };
  if (kind !== 'tag' || tag === undefined || rest.length !== 3) return null;
  const decoded = decode(tag);
  return decoded !== null && TAG_PATTERN.test(decoded) ? { repo, tag: decoded } : null;
}

function isUnsafeSegment(segment: string): boolean {
  const decoded = decode(segment);
  return decoded === null || decoded === '' || decoded === '.' || decoded === '..' || /[\\/\0]/.test(decoded);
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Liest das npm-Feld `repository` (String oder `{ url }`); nur GitHub zaehlt. */
export function parseRepositoryField(value: unknown): string | null {
  const url = value && typeof value === 'object' ? (value as { url?: unknown }).url : value;
  if (typeof url !== 'string') return null;
  const normalized = url.trim().replace(/^git\+(?=https:)/i, '');
  if (/^github:/i.test(normalized)) return parseRepoSlug(normalized.slice('github:'.length));
  return parsePluginUrl(normalized)?.repo ?? null;
}

/** GitHub unterscheidet bei Owner und Repo keine Gross-/Kleinschreibung. */
export function isSameRepo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
