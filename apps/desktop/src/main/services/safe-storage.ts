import { createRequire } from 'node:module';
import { join } from 'node:path';

const requireElectron = createRequire(join(process.cwd(), 'plugin-noop.js'));

/** Lazy-Zugriff auf Electron safeStorage (im Test/ohne Electron undefined). */
export function electronSafeStorage(): Electron.SafeStorage | undefined {
  // Ausserhalb von Electron (Vitest/Node) wuerde `require('electron')` das
  // Electron-Binary nachladen (electron/index.js) - der Keystore ist dort
  // ohnehin nicht verfuegbar. `process.versions.electron` existiert nur im
  // Electron-Prozess und verhindert den ungewollten Download.
  if (!process.versions.electron) {
    return undefined;
  }
  try {
    return (requireElectron('electron') as typeof import('electron')).safeStorage;
  } catch {
    return undefined;
  }
}

/**
 * Linux ohne Keyring: Electron meldet dann das Backend `basic_text`, bei dem der
 * Schluessel fest im Chromium-Code steht (kein Schutz). Andere Plattformen/Backends
 * kennen `getSelectedStorageBackend` nicht und gelten als sicher.
 */
export function isInsecureStorageBackend(safe: Electron.SafeStorage): boolean {
  const readBackend = (safe as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend;
  if (typeof readBackend !== 'function') {
    return false;
  }
  try {
    return readBackend.call(safe) === 'basic_text';
  } catch {
    return false;
  }
}
