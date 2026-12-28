import type { UpdateChannel, UpdateCheckResult } from '@ssh-central/ipc-contracts';

/**
 * GitHub-Release-Check fuer die Update-Erinnerung beim App-Start.
 *
 * - Fragt die GitHub-Releases-API ab (Repo ist Open Source).
 * - Im Kanal 'stable' wird `/releases/latest` genutzt; Pre-Releases werden ignoriert.
 * - Im Kanal 'dev' wird die Release-Liste gefiltert: stabile Releases plus Pre-Releases
 *   mit dem Develop-Suffix `-dev.<n>`.
 * - Vergleich per Semver (`isNewerVersion`), inkl. korrekter Pre-Release-Reihenfolge.
 * - Fehler (kein Netz, API/403, Rate-Limit) werden STILL ignoriert - ein fehlgeschlagener
 *   Check darf den App-Start nie stoeren oder den User nerven.
 *
 * Der Fetch ist injiziert (Standard: Electron `net.fetch` in index.ts), damit der Service
 * ohne Electron-Harness in Tests laeuft.
 */

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  /** Pre-Release (z.B. "3" aus `1.2.0-3` oder "dev.12") oder null. */
  prerelease: string | null;
}

export function parseVersion(version: string): ParsedVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version.trim());
  if (!match) {
    return null;
  }
  return {
    major: Number.parseInt(match[1]!, 10),
    minor: Number.parseInt(match[2]!, 10),
    patch: Number.parseInt(match[3]!, 10),
    prerelease: match[4] ?? null,
  };
}

/**
 * Semver-Pre-Release-Vergleich (SemVer 2.0): Identifier sind punkt-getrennt, numerische
 * Identifier werden numerisch verglichen und haben niedrigere Prioritaet als alphanumerische.
 * Ein Release ohne Pre-Release ist immer neuer als eines mit Pre-Release derselben Version.
 */
export function comparePrerelease(a: string | null, b: string | null): number {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  const aParts = a.split('.');
  const bParts = b.split('.');
  const length = Math.max(aParts.length, bParts.length);
  for (let index = 0; index < length; index += 1) {
    const left = aParts[index];
    const right = bParts[index];
    if (left === undefined) {
      return -1;
    }
    if (right === undefined) {
      return 1;
    }
    if (left === right) {
      continue;
    }
    const leftIsNumeric = /^\d+$/.test(left);
    const rightIsNumeric = /^\d+$/.test(right);
    if (leftIsNumeric && rightIsNumeric) {
      const difference = Number.parseInt(left, 10) - Number.parseInt(right, 10);
      if (difference !== 0) {
        return difference;
      }
    } else if (leftIsNumeric) {
      return -1;
    } else if (rightIsNumeric) {
      return 1;
    } else {
      return left < right ? -1 : 1;
    }
  }
  return 0;
}

/** Vergleicht zwei Versionen: negativ wenn a < b, 0 wenn gleich, positiv wenn a > b. */
export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) {
    return a.major - b.major;
  }
  if (a.minor !== b.minor) {
    return a.minor - b.minor;
  }
  if (a.patch !== b.patch) {
    return a.patch - b.patch;
  }
  return comparePrerelease(a.prerelease, b.prerelease);
}

/** true, wenn `latest` eine neuere Version als `current` ist (bei Fehler false). */
export function isNewerVersion(current: string, latest: string): boolean {
  const currentParsed = parseVersion(current);
  const latestParsed = parseVersion(latest);
  if (!currentParsed || !latestParsed) {
    return false;
  }
  return compareVersions(latestParsed, currentParsed) > 0;
}

export type FetchLike = (url: string) => Promise<{ status: number; json(): Promise<unknown> }>;

interface GitHubReleaseResponse {
  tag_name?: string;
  html_url?: string;
  prerelease?: boolean;
}

/** Develop-Pre-Releases tragen den Vertrags-Suffix `-dev.<n>` (z.B. `1.4.0-dev.12`). */
export function isDevPrerelease(parsed: ParsedVersion): boolean {
  return parsed.prerelease?.startsWith('dev.') ?? false;
}

/** Darf dieses Release im angegebenen Kanal beruecksichtigt werden? */
export function isReleaseAllowed(version: string, channel: UpdateChannel): boolean {
  const parsed = parseVersion(version);
  if (!parsed) {
    return false;
  }
  if (channel === 'stable') {
    return parsed.prerelease === null;
  }
  return parsed.prerelease === null || isDevPrerelease(parsed);
}

/** Validiert ein einzelnes Release-Objekt aus der unvertrauenswuerdigen API-Antwort. */
function toReleaseResponse(item: unknown): GitHubReleaseResponse | null {
  if (!item || typeof item !== 'object') {
    return null;
  }
  const record = item as Record<string, unknown>;
  if (typeof record.tag_name !== 'string') {
    return null;
  }
  const release: GitHubReleaseResponse = { tag_name: record.tag_name };
  if (typeof record.html_url === 'string') {
    release.html_url = record.html_url;
  }
  if (typeof record.prerelease === 'boolean') {
    release.prerelease = record.prerelease;
  }
  return release;
}

function normalizeReleases(body: unknown): GitHubReleaseResponse[] {
  const items = Array.isArray(body) ? body : [body];
  return items.map(toReleaseResponse).filter((item): item is GitHubReleaseResponse => item !== null);
}

function selectLatestRelease(releases: GitHubReleaseResponse[], channel: UpdateChannel): GitHubReleaseResponse | null {
  let best: { release: GitHubReleaseResponse; parsed: ParsedVersion } | null = null;
  for (const release of releases) {
    const tag = release.tag_name?.replace(/^v/, '');
    if (!tag) {
      continue;
    }
    const parsed = parseVersion(tag);
    if (!parsed || !isReleaseAllowed(tag, channel)) {
      continue;
    }
    if (!best || compareVersions(parsed, best.parsed) > 0) {
      best = { release, parsed };
    }
  }
  return best?.release ?? null;
}

export class ReleaseChecker {
  private channel: UpdateChannel;

  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly repo = 'alexanderkochdev/ssh-central',
    channel: UpdateChannel = 'stable',
  ) {
    this.channel = channel;
  }

  /** Setzt den Update-Kanal (wird beim Start und bei einer Kanal-Aenderung aufgerufen). */
  setChannel(channel: UpdateChannel): void {
    this.channel = channel;
  }

  getChannel(): UpdateChannel {
    return this.channel;
  }

  /**
   * Fragt den neuesten Release im aktuellen Kanal ab.
   *
   * @param currentVersion Installierte Version (app.getVersion()).
   * @param canAutoUpdate  Kann sich dieser Build selbst aktualisieren (electron-updater)?
   *                       Wird nur durchgereicht, damit die UI zwischen In-App-Update und
   *                       manuellem Download unterscheiden kann.
   * @param channel        Optionaler Kanal-Override (Standard: gesetzter Kanal).
   */
  async check(
    currentVersion: string,
    canAutoUpdate = false,
    channel: UpdateChannel = this.channel,
  ): Promise<UpdateCheckResult> {
    try {
      const url =
        channel === 'dev'
          ? `https://api.github.com/repos/${this.repo}/releases?per_page=30`
          : `https://api.github.com/repos/${this.repo}/releases/latest`;
      const response = await this.fetchImpl(url);
      if (response.status !== 200) {
        return { current: currentVersion, latest: null, available: false, canAutoUpdate };
      }
      const body = await response.json();
      const selected = selectLatestRelease(normalizeReleases(body), channel);
      const latest = selected?.tag_name?.replace(/^v/, '') ?? null;
      const isNewer = latest ? isNewerVersion(currentVersion, latest) : false;
      const current = parseVersion(currentVersion);
      // Wer mit einem Develop-Build auf 'stable' wechselt, soll die letzte Stable-Version bekommen.
      const isStableSwitch =
        channel === 'stable' && latest !== null && !isNewer && current !== null && isDevPrerelease(current);
      const result: UpdateCheckResult = {
        current: currentVersion,
        latest,
        available: isNewer || isStableSwitch,
        canAutoUpdate,
      };
      if (isStableSwitch) {
        result.isStableSwitch = true;
      }
      if (selected?.html_url) {
        result.url = selected.html_url;
      }
      return result;
    } catch {
      // Netz-/API-Fehler: still ueberspringen.
      return { current: currentVersion, latest: null, available: false, canAutoUpdate };
    }
  }
}
