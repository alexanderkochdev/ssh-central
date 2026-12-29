import { promises as fs } from 'node:fs';
import { renameWithRetry } from '@ssh-central/vault';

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
