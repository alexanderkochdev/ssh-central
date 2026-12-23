import { promises as fs } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

/** Virenscanner und Indexdienste halten unter Windows frisch geschriebene Dateien kurz fest. */
const LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_DELAYS_MS = [50, 100, 200, 400, 800, 1000];

export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (const waitMs of RETRY_DELAYS_MS) {
    try {
      return await fs.rename(from, to);
    } catch (err) {
      if (!LOCK_CODES.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
    }
    await delay(waitMs);
  }
  return fs.rename(from, to);
}

/** Entfernt Datei oder Ordner; ein fehlender Pfad ist kein Fehler. */
export async function removePath(path: string): Promise<void> {
  await fs.rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** Schreibt atomar: Leser sehen entweder den alten oder den neuen Inhalt. */
export async function writeFileAtomic(path: string, content: string, mode?: number): Promise<void> {
  const tmp = `${path}.tmp`;
  await fs.writeFile(tmp, content, { encoding: 'utf8', mode });
  await renameWithRetry(tmp, path);
}
