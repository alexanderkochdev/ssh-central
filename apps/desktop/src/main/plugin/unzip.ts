import unzipper from 'unzipper';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { withErrorCode } from '@ssh-central/ipc-contracts';

export interface ZipLimits {
  maxBytes: number;
  maxFiles: number;
}

export const ZIP_LIMITS: ZipLimits = { maxBytes: 200 * 1024 * 1024, maxFiles: 5000 };

export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipLimitError';
  }
}

/**
 * Entpackt eine ZIP-Datei (Pfad oder Inhalt) sicher in das Zielverzeichnis (Zip-Slip-Schutz):
 * Entries, die außerhalb des Zielverzeichnisses landen würden (Path Traversal),
 * werden übersprungen. Liefert die absoluten Pfade der geschriebenen Dateien.
 *
 * Die Grenzen zaehlen die tatsaechlich entpackten Bytes; Groessenangaben im Archiv sind
 * unvertrauenswuerdig. Wirft bei Ueberschreitung `ZipLimitError`.
 */
export async function extractZip(
  source: string | Buffer,
  targetDir: string,
  limits: ZipLimits = ZIP_LIMITS,
): Promise<string[]> {
  const zip = await unzipper.Open.buffer(await readArchive(source, limits));
  const root = resolve(targetDir);
  const written: string[] = [];
  if (zip.files.length > limits.maxFiles) {
    throw new ZipLimitError(
      withErrorCode(`Archiv enthaelt mehr als ${limits.maxFiles} Eintraege.`, 'plugin.archiveTooLarge'),
    );
  }

  let extractedBytes = 0;
  const countBytes = (): Transform =>
    new Transform({
      transform(chunk: Buffer, _encoding, done) {
        extractedBytes += chunk.length;
        if (extractedBytes > limits.maxBytes) {
          done(
            new ZipLimitError(
              withErrorCode(`Archiv ist entpackt groesser als ${limits.maxBytes} Bytes.`, 'plugin.archiveTooLarge'),
            ),
          );
        } else {
          done(null, chunk);
        }
      },
    });

  for (const entry of zip.files) {
    const dest = resolve(root, entry.path);
    if (dest !== root && !dest.startsWith(root + sep)) {
      continue; // Zip-Slip / absolute Pfade im Archiv abwehren.
    }
    if (entry.type === 'Directory') {
      continue;
    }
    await mkdir(dirname(dest), { recursive: true });
    const content = entry.stream();
    // unzipper kann nach einem Abbruch erneut `error` melden; ohne Listener stuerzt der Prozess ab.
    content.on('error', () => {});
    await pipeline(content, countBytes(), createWriteStream(dest));
    written.push(dest);
  }
  return written;
}

async function readArchive(source: string | Buffer, limits: ZipLimits): Promise<Buffer> {
  if (typeof source !== 'string') return source;
  if ((await stat(source)).size > limits.maxBytes) {
    throw new ZipLimitError(
      withErrorCode(`Archiv ist groesser als ${limits.maxBytes} Bytes.`, 'plugin.archiveTooLarge'),
    );
  }
  return readFile(source);
}
