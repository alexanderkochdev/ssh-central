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

/** Private OSC-Sequenz: Terminals zeigen sie nicht an, ein Fenster an der Session bleibt also sauber. */
const MARKER_PREFIX = '\x1b]7717;ssh-central;';
const MARKER_END = '\x07';
const INTERRUPT = '\x03';
const DISCARD_ATTEMPTS = 3;
const DISCARD_TIMEOUT_MS = 2_000;
/** Ctrl+C leert auch den Eingabepuffer des Terminals; was zu frueh folgt, ginge mit verloren. */
const INTERRUPT_PAUSE_MS = 100;
/** Ein Terminal nimmt hoechstens 4096 Bytes je Zeile an; 800 Zeichen passen auch voll gequotet hinein. */
const CHUNK_LENGTH = 800;
/**
 * Ersetzt die Login-Shell durch eine ohne Aliasse, Prompt-Hooks und Zeileneditor. Sonst verfaelschen z. B.
 * `rm='rm -i'` oder die Tab-Vervollstaendigung Kommandos. Umgebung und Verzeichnis bleiben erhalten. Die Zeile
 * enthaelt nur, was auch fish und csh verstehen. Das Signal kommt, sobald die alte Shell nicht mehr mitliest:
 * zsh verschluckt sonst, was waehrend des Wechsels eintrifft.
 */
const READY_SIGNAL = `${MARKER_PREFIX}ready${MARKER_END}`;
const READY_TIMEOUT_MS = 5_000;
const CLEAN_SHELL_COMMAND =
  'exec env PS1= PS2= /bin/sh -c \'printf "\\033]7717;ssh-central;%s\\007" ready; if command -v bash >/dev/null 2>&1; ' +
  "then exec bash --noprofile --norc --noediting +H -i; else exec sh -i; fi'\n";
/** Shell-Setup fuer saubere Tool-Ausgaben: Echo, Prompts und Verlaufsdatei abschalten. */
const PRIME_COMMAND = "stty -echo 2>/dev/null; PS1=''; PS2=''; unset HISTFILE; :";

/**
 * Baut die Eingabe fuer die Shell: Kommando in eine Variable, dann `eval` und Marker mit Exit-Code als EINE Gruppe.
 * Die Shell liest die Gruppe samt Marker, bevor sie sie ausfuehrt. Stuende der Marker in einer eigenen Zeile, naehme
 * ihn ein Kommando mit, das selbst liest, oder sudo verwuerfe ihn vor der Passwortabfrage. `eval` haelt Syntaxfehler
 * im Kommando. Der Marker wird per `printf` zusammengesetzt und kommt in einem Echo nicht vollstaendig vor.
 */
export function buildShellCommand(command: string, token: string): string {
  const characters = Array.from(command.replace(/(?:\r?\n)+$/, ''));
  const lines = ["__sshc=''"];
  for (let start = 0; start < characters.length; start += CHUNK_LENGTH) {
    const chunk = characters.slice(start, start + CHUNK_LENGTH).join('');
    lines.push(`__sshc=$__sshc'${chunk.replaceAll("'", "'\\''")}'`);
  }
  lines.push('{ command eval "$__sshc"', `}; printf '\\033]7717;ssh-central;%s;%s\\007' '${token}' "$?"`, '');
  return lines.join('\n');
}

/** Parst eine vollstaendige Marker-Zeile aus dem Session-Puffer (oder null, wenn noch unvollstaendig). */
export function extractShellResult(buffer: string, token: string): { exitCode: number; output: string } | null {
  const marker = `${MARKER_PREFIX}${token};`;
  const idx = buffer.indexOf(marker);
  const end = idx < 0 ? -1 : buffer.indexOf(MARKER_END, idx);
  if (end < 0) {
    return null;
  }
  return { exitCode: Number(buffer.slice(idx + marker.length, end)), output: buffer.slice(0, idx) };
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
  const marker = `${MARKER_PREFIX}${token};`;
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
      const result = extractShellResult(pending, token);
      if (!result) {
        // Exit-Code noch nicht vollstaendig angekommen.
        return false;
      }
      appendOutput(result.output);
      settle({
        success: result.exitCode === 0,
        exitCode: result.exitCode,
        output,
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

/**
 * Raeumt auf, was der Nutzer ueber das letzte Kommando hinaus getippt hat: Ctrl+C beendet eine angefangene Eingabe,
 * die Ausgabe bis zum Marker wird verworfen. Sonst landete beides beim naechsten Kommando.
 */
export async function discardTypedInput(channel: ShellSessionChannel, sessionId: string): Promise<void> {
  for (let attempt = 0; attempt < DISCARD_ATTEMPTS; attempt += 1) {
    await channel.write(sessionId, INTERRUPT);
    await new Promise((resolve) => setTimeout(resolve, INTERRUPT_PAUSE_MS));
    const result = await runShellCommand(channel, sessionId, ':', DISCARD_TIMEOUT_MS);
    if (result.success) return;
  }
  throw new Error('Die Shell-Session antwortet nicht mehr.');
}

/** Macht ein Kommando zur Anzeigezeile im Terminal; Steuerzeichen koennten sonst die Anzeige manipulieren. */
export function formatCommandLine(label: string): string {
  const lines = label.trimEnd().split(/\r?\n/);
  // eslint-disable-next-line no-control-regex -- genau diese Zeichen sollen weg
  const printable = lines.map((line) => line.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '));
  return `\r\n\x1b[1;36m$ ${printable.join('\r\n  ')}\x1b[0m\r\n`;
}

/** Erste Zeile im Fenster: wem die Session gehoert und wann Eingaben ankommen. */
export function formatSessionNotice(plugin: string, isGerman: boolean): string {
  const notice = isGerman
    ? `Session von ${plugin}. Eingaben erreichen nur laufende Befehle. Schließen beendet die Session.`
    : `Session of ${plugin}. Input only reaches running commands. Closing ends the session.`;
  return `\x1b[2m[SSH Central] ${notice}\x1b[0m\r\n`;
}

/** Wartet auf das Bereit-Signal; ohne (keine POSIX-Umgebung) geht es nach einer Frist trotzdem weiter. */
async function startCleanShell(channel: ShellSessionChannel, sessionId: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let received = '';
    const finish = (): void => {
      clearTimeout(timer);
      unsubscribeData();
      unsubscribeClose();
      resolve();
    };
    const timer = setTimeout(finish, READY_TIMEOUT_MS);
    const unsubscribeData = channel.onData(sessionId, (chunk) => {
      received += chunk;
      if (received.includes(READY_SIGNAL)) finish();
      received = received.slice(-READY_SIGNAL.length);
    });
    const unsubscribeClose = channel.onClose(sessionId, finish);
    channel.write(sessionId, CLEAN_SHELL_COMMAND).catch((err: unknown) => {
      finish();
      reject(err as Error);
    });
  });
}

/** Richtet eine frische Shell-Session fuer Tool-Ausgaben ein (saubere Shell, kein Echo/Prompt). */
export async function primeShellSession(channel: ShellSessionChannel, sessionId: string): Promise<void> {
  await startCleanShell(channel, sessionId);
  await runShellCommand(channel, sessionId, PRIME_COMMAND, 10_000);
}
