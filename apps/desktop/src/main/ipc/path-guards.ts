import path from 'node:path';
import { withErrorCode } from '@ssh-central/ipc-contracts';

/** Schutz vor offensichtlich unsicheren Pfaden (Traversal nach oben, relative Pfade). */
export function assertSafePath(p: string): void {
  if (!path.isAbsolute(p)) {
    throw new Error(withErrorCode('Nur absolute Pfade sind erlaubt.', 'path.notAbsolute'));
  }
  if (p.includes('\0')) {
    throw new Error(withErrorCode('Ungueltiger Pfad.', 'path.invalid'));
  }
}

// Kritische Systempfade, die von destruktiven Ops (Loeschen/Umbenennen/Anlegen) ausgenommen sind.
const PROTECTED_PATHS: string[] =
  process.platform === 'win32'
    ? ['C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData']
    : ['/etc', '/usr', '/bin', '/sbin', '/boot', '/dev', '/proc', '/sys', '/lib', '/lib64', '/root'];

/**
 * Verhindert destruktive Operationen (Loeschen/Umbenennen/Anlegen) auf dem Dateisystem-Root
 * und in kritischen Systemverzeichnissen (Defense-in-Depth gegen Renderer-Kompromittierung).
 */
export function assertNotProtected(p: string): void {
  const trimmed = p.replace(/[\\/]+$/, '');
  // Root erkennen: "/", "//", "C:\", "C:/" (trailing Slashes werden vorher entfernt).
  if (trimmed === '' || trimmed === '/' || /^[a-zA-Z]:$/.test(trimmed)) {
    throw new Error(withErrorCode('Dieser Systempfad ist geschuetzt.', 'path.protected'));
  }
  const lower = trimmed.toLowerCase();
  for (const sys of PROTECTED_PATHS) {
    const sysLower = sys.toLowerCase();
    if (lower === sysLower || lower.startsWith(sysLower + path.sep)) {
      throw new Error(withErrorCode('Dieser Systempfad ist geschuetzt.', 'path.protected'));
    }
  }
}
