import type { ConnectionManager } from './connection-manager.js';
import type { HostConnectionConfig } from './types.js';

/** Maximale Groesse der gesammelten Kommando-Ausgabe (Schutz vor Speicher-/Kontext-Flut). */
export const MAX_COMMAND_OUTPUT_BYTES = 256 * 1024;

/** Ergebnis eines einzelnen Kommando-Laufs (ohne Secrets). */
export interface CommandRunOutcome {
  success: boolean;
  /** Exit-Code des Kommandos (sofern die Session normal beendet wurde). */
  exitCode?: number;
  /** Kumulierter stdout/stderr des Kommandos. */
  output: string;
  /** Fehlermeldung (Verbindung, Timeout, Stream-Fehler). */
  error?: string;
  /** true, wenn die Ausgabe das Limit (`MAX_COMMAND_OUTPUT_BYTES`) ueberschritt und gekappt wurde. */
  truncated?: boolean;
}

/**
 * Fuehrt ein einzelnes, nicht-interaktives Kommando auf einer (geteilten) Verbindung aus.
 * Multiplexing: nutzt die bestehende ConnectionManager-Verbindung, falls vorhanden.
 * Wird u.a. vom Multi-Host Command Runner genutzt. Reine Main-Process-Logik.
 */
export class CommandRunner {
  constructor(private readonly connections: ConnectionManager) {}

  async run(
    hostId: string,
    config: HostConnectionConfig,
    command: string,
    timeoutMs = 30_000,
    stdin?: string,
  ): Promise<CommandRunOutcome> {
    let client;
    try {
      client = await this.connections.acquire(hostId, config);
    } catch (err) {
      // acquire hat den refcount bereits erhoeht; balancieren, damit keine Verbindung leakt.
      this.connections.release(hostId);
      return { success: false, output: '', error: (err as Error).message };
    }
    let stream: import('ssh2').ClientChannel | undefined;
    let settled = false;
    const chunks: Buffer[] = [];
    let collected = 0;
    let truncated = false;
    const output = (): string => Buffer.concat(chunks).toString('utf8');

    const settle = (outcome: CommandRunOutcome): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      this.connections.release(hostId);
      resolve(outcome);
    };

    let resolve!: (outcome: CommandRunOutcome) => void;
    const promise = new Promise<CommandRunOutcome>((res) => {
      resolve = res;
    });

    const timer = setTimeout(() => {
      stream?.end();
      settle({
        success: false,
        output: output(),
        error: `Timeout nach ${timeoutMs} ms`,
        ...(truncated ? { truncated: true } : {}),
      });
    }, timeoutMs);

    client.exec(command, (err, execStream) => {
      if (err) {
        settle({ success: false, output: '', error: err.message });
        return;
      }
      stream = execStream;
      if (stdin !== undefined) {
        execStream.write(stdin);
        execStream.end();
      }
      const collect = (chunk: Buffer): void => {
        if (truncated) {
          return;
        }
        const remaining = MAX_COMMAND_OUTPUT_BYTES - collected;
        if (chunk.length <= remaining) {
          chunks.push(chunk);
          collected += chunk.length;
          return;
        }
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          collected = MAX_COMMAND_OUTPUT_BYTES;
        }
        truncated = true;
      };
      execStream.on('data', collect);
      // ssh2 liefert stderr als eigenen Stream.
      execStream.stderr.on('data', collect);
      execStream.on('close', (code: number | null) => {
        settle({
          success: code === 0,
          exitCode: code ?? undefined,
          output: output(),
          ...(truncated ? { truncated: true } : {}),
        });
      });
      execStream.on('error', (streamErr: Error) => {
        settle({
          success: false,
          output: output(),
          error: streamErr.message,
          ...(truncated ? { truncated: true } : {}),
        });
      });
    });

    return promise;
  }
}
