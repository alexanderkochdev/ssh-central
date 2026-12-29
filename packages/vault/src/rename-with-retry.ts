import { promises as fs } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

/** Virenscanner und Indexdienste halten unter Windows frisch geschriebene Dateien kurz fest. */
const LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_DELAYS_MS = [50, 100, 200, 400, 800, 1000];

/** Ersetzt `to` durch `from` und wartet kurze Sperren ab (insgesamt rund 2,5 s). */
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
