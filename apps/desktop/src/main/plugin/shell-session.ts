import { randomBytes } from 'node:crypto';
import { MAX_COMMAND_OUTPUT_BYTES } from '@ssh-central/ssh-core';

/** Ergebnis eines Kommandos in einer persistenten Shell-Session. */
export interface ShellCommandResult {
  success: boolean;
  exitCode?: number;
  output: string;
  error?: string;
  /** true, wenn die Ausgabe das Limit ueberschritt und gekappt wurde. */
  truncated?: boolean;
}

/** Minimaler Zugriff auf eine (interaktive) Terminal-Session im Main-Process. */
export interface ShellSessionChannel {
  write(sessionId: string, data: string): Promise<void>;
  onData(sessionId: string, listener: (chunk: string) => void): () => void;
  onClose(sessionId: string, listener: (err?: Error) => void): () => void;
}

const MARKER_PREFIX = '__SSH_CENTRAL_';
/** Shell-Setup fuer saubere Tool-Ausgaben: Echo und Prompts abschalten (POSIX-nahe Shells). */
const PRIME_COMMAND =
  "stty -echo 2>/dev/null; PS1=''; PS2=''; PROMPT=''; RPROMPT=''; PROMPT_COMMAND=''; export PS1 PS2 2>/dev/null; :";

/**
 * Baut die Zeile fuer die Shell: erst das Nutzer-Kommando, dann ein Marker mit Exit-Code.
 * Der Marker wird per `printf` aus Teilen zusammengesetzt, sodass er in der Echo-Zeile
 * (falls `stty -echo` nicht greift) nicht vollstaendig vorkommt.
 */
export function buildShellCommand(command: string, token: string): string {
  const trimmed = command.replace(/\r?\n+$/, '');
  return `${trimmed}\nprintf '\\n%s%s__%s\\n' '${MARKER_PREFIX}' '${token}' "$?"\n`;
}

/** Parst eine vollstaendige Marker-Zeile aus dem Session-Puffer (oder null, wenn noch unvollstaendig). */
export function extractShellResult(buffer: string, token: string): { exitCode: number; output: string } | null {
  const marker = `${MARKER_PREFIX}${token}__`;
  const idx = buffer.indexOf(marker);
  if (idx < 0) {
    return null;
  }
  const after = buffer.slice(idx + marker.length);
  const codeMatch = /^(-?\d+)\r?\n/.exec(after);
  if (!codeMatch) {
    return null;
  }
  return {
    exitCode: Number(codeMatch[1]),
    output: buffer.slice(0, idx).replace(/^\r?\n/, '').replace(/\r?\n$/, ''),
  };
}

/**
 * Fuehrt ein Kommando in einer bestehenden Shell-Session aus und wartet auf das Marker-Ende
 * (inkl. Exit-Code). Die Ausgabe wird auf `maxOutputBytes` gekappt; bei Timeout wird Ctrl+C
 * gesendet und ein Fehlerergebnis geliefert. Die Session bleibt danach weiter nutzbar.
 */
export async function runShellCommand(
  channel: ShellSessionChannel,
  sessionId: string,
  command: string,
  timeoutMs = 30_000,
  maxOutputBytes = MAX_COMMAND_OUTPUT_BYTES,
): Promise<ShellCommandResult> {
  const token = randomBytes(12).toString('hex');
  const marker = `${MARKER_PREFIX}${token}__`;
  const line = buildShellCommand(command, token);

  return new Promise<ShellCommandResult>((resolve) => {
    let settled = false;
    let output = '';
    let outputBytes = 0;
    let truncated = false;
    let pending = '';
    let unsubscribeData: () => void = () => {};
    let unsubscribeClose: () => void = () => {};

    const appendOutput = (text: string): void => {
      if (text === '' || truncated) {
        return;
      }
      const size = Buffer.byteLength(text, 'utf8');
      if (outputBytes + size <= maxOutputBytes) {
        output += text;
        outputBytes += size;
        return;
      }
      const remaining = maxOutputBytes - outputBytes;
      if (remaining > 0) {
        output += Buffer.from(text, 'utf8').subarray(0, remaining).toString('utf8');
        outputBytes = maxOutputBytes;
      }
      truncated = true;
    };

    const settle = (result: ShellCommandResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      unsubscribeData();
      unsubscribeClose();
      resolve(result);
    };

    const tryFinish = (): boolean => {
      const idx = pending.indexOf(marker);
      if (idx < 0) {
        // Ende des Puffers zurueckhalten, damit ein ueber Chunks geteilter Marker nicht
        // als Ausgabe abgeschnitten wird.
        const keep = marker.length + 16;
        if (pending.length > keep) {
          appendOutput(pending.slice(0, pending.length - keep));
          pending = pending.slice(-keep);
        }
        return false;
      }
      const after = pending.slice(idx + marker.length);
      const codeMatch = /^(-?\d+)\r?\n/.exec(after);
      if (!codeMatch) {
        // Exit-Code/Zeilenende noch nicht vollstaendig angekommen.
        return false;
      }
      appendOutput(pending.slice(0, idx));
      const exitCode = Number(codeMatch[1]);
      const text = output.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
      settle({
        success: exitCode === 0,
        exitCode,
        output: text,
        ...(truncated ? { truncated: true } : {}),
      });
      return true;
    };

    const timer = setTimeout(() => {
      // Haengenden Befehl in der Shell abbrechen, damit die Session synchron bleibt.
      void channel.write(sessionId, '\x03').catch(() => {});
      settle({
        success: false,
        output,
        error: `Timeout nach ${timeoutMs} ms`,
        ...(truncated ? { truncated: true } : {}),
      });
    }, timeoutMs);

    unsubscribeData = channel.onData(sessionId, (chunk) => {
      if (settled) {
        return;
      }
      pending += chunk;
      tryFinish();
    });
    unsubscribeClose = channel.onClose(sessionId, (err) => {
      settle({
        success: false,
        output,
        error: err?.message ?? 'Session geschlossen',
        ...(truncated ? { truncated: true } : {}),
      });
    });

    void channel.write(sessionId, line).catch((err: unknown) => {
      settle({ success: false, output: '', error: (err as Error).message });
    });
  });
}

/** Richtet eine frische Shell-Session fuer Tool-Ausgaben ein (Echo/Prompt aus) und verwirft das Ergebnis. */
export async function primeShellSession(channel: ShellSessionChannel, sessionId: string): Promise<void> {
  await runShellCommand(channel, sessionId, PRIME_COMMAND, 10_000);
}
