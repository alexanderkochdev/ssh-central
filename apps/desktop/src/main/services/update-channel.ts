import type { UpdateChannel } from '@ssh-central/ipc-contracts';
import { isDevPrerelease, parseVersion } from './release-checker.js';

/**
 * Standard-Update-Kanal und Kanal-Aufloesung.
 *
 * Develop-Builds (`<version>-dev.<n>`) sollen ohne gespeicherten Kanal automatisch dem
 * Develop-Kanal folgen - sonst wuerde der Updater auf einem Dev-Build die aeltere
 * Stable-Version als Update anbieten. Ein explizit gespeicherter Kanal hat immer Vorrang.
 */

/** true, wenn die Version eine Develop-Pre-Release-Version (`-dev.<n>`) ist. */
export function isDevelopBuild(version: string): boolean {
  const parsed = parseVersion(version);
  return parsed !== null && isDevPrerelease(parsed);
}

/** Standard-Kanal fuer einen Build ohne gespeicherte Kanal-Einstellung. */
export function defaultUpdateChannel(appVersion: string): UpdateChannel {
  return isDevelopBuild(appVersion) ? 'dev' : 'stable';
}

/**
 * Effektiver Update-Kanal: ein gespeicherter Kanal gewinnt immer, sonst entscheidet die
 * installierte Version (Dev-Build -> develop, sonst stable).
 */
export function resolveUpdateChannel(stored: UpdateChannel | undefined, appVersion: string): UpdateChannel {
  if (stored === 'stable' || stored === 'dev') {
    return stored;
  }
  return defaultUpdateChannel(appVersion);
}
