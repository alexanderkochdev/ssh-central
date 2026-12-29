import { spawnSync } from 'node:child_process';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { MAX_COMMAND_OUTPUT_BYTES } from '@ssh-central/ssh-core';
import {
  buildShellCommand,
  discardTypedInput,
  extractShellResult,
  formatCommandLine,
  formatSessionNotice,
  primeShellSession,
  runShellCommand,
  type ShellSessionChannel,
} from '../src/main/plugin/shell-session.js';

interface TestChannel {
  channel: ShellSessionChannel;
  writes: Array<{ sessionId: string; data: string }>;
  emitData(sessionId: string, chunk: string): void;
  emitClose(sessionId: string, err?: Error): void;
}

function makeChannel(): TestChannel {
  const dataListeners = new Map<string, Set<(chunk: string) => void>>();
  const closeListeners = new Map<string, Set<(err?: Error) => void>>();
  const writes: Array<{ sessionId: string; data: string }> = [];
  const channel: ShellSessionChannel = {
    write: async (sessionId, data) => {
      writes.push({ sessionId, data });
    },
    onData: (sessionId, listener) => {
      const set = dataListeners.get(sessionId) ?? new Set();
      set.add(listener);
      dataListeners.set(sessionId, set);
      return () => set.delete(listener);
    },
    onClose: (sessionId, listener) => {
      const set = closeListeners.get(sessionId) ?? new Set();
      set.add(listener);
      closeListeners.set(sessionId, set);
      return () => set.delete(listener);
    },
  };
  return {
    channel,
    writes,
    emitData: (sessionId, chunk) => {
      for (const listener of dataListeners.get(sessionId) ?? []) {
        listener(chunk);
      }
    },
    emitClose: (sessionId, err) => {
      for (const listener of closeListeners.get(sessionId) ?? []) {
        listener(err);
      }
    },
  };
}

async function flushUntil(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !predicate(); i += 1) {
    await Promise.resolve();
  }
}

function tokenOf(written: string): string {
  const match = /ssh-central;%s;%s\\007' '([0-9a-f]+)'/.exec(written);
  if (!match?.[1]) {
    throw new Error(`Kein Marker-Token in: ${written}`);
  }
  return match[1];
}

afterEach(() => {
  vi.useRealTimers();
});

describe('shell-session', () => {
  it('buildShellCommand haengt den Marker an das Kommando und vermeidet ihn im Echo', () => {
    const line = buildShellCommand('echo hi\n', 'abc123');
    expect(line).toBe(
      "__sshc=''\n__sshc=$__sshc'echo hi'\n" +
        '{ command eval "$__sshc"\n' +
        "}; printf '\\033]7717;ssh-central;%s;%s\\007' 'abc123' \"$?\"\n",
    );
    // Der zusammengesetzte Marker taucht im geschriebenen Text nicht vollstaendig auf.
    expect(line).not.toContain('ssh-central;abc123;');
  });

  it('extractShellResult parst Exit-Code und Ausgabe aus dem Puffer', () => {
    expect(extractShellResult('hallo\r\n\x1b]7717;ssh-central;tok;0\x07', 'tok')).toEqual({
      exitCode: 0,
      output: 'hallo\r\n',
    });
    expect(extractShellResult('\x1b]7717;ssh-central;tok;7\x07', 'tok')).toEqual({ exitCode: 7, output: '' });
    expect(extractShellResult('ohne marker', 'tok')).toBeNull();
    expect(extractShellResult('\x1b]7717;ssh-central;tok;1', 'tok')).toBeNull();
  });

  it('fuehrt ein Kommando aus und liefert Ausgabe + Exit-Code', async () => {
    const t = makeChannel();
    const promise = runShellCommand(t.channel, 's1', 'echo hi', 1000);
    await flushUntil(() => t.writes.length > 0);
    const token = tokenOf(t.writes[0]!.data);

    // Marker absichtlich ueber zwei Chunks verteilt.
    t.emitData('s1', 'hallo\x1b]7717;ssh-central;' + token.slice(0, 6));
    t.emitData('s1', token.slice(6) + ';3\x07');

    const result = await promise;
    expect(result).toEqual({ success: false, exitCode: 3, output: 'hallo' });
  });

  it('kappt riesige Ausgaben und erkennt den Marker trotzdem', async () => {
    const t = makeChannel();
    const promise = runShellCommand(t.channel, 's1', 'yes', 1000);
    await flushUntil(() => t.writes.length > 0);
    const token = tokenOf(t.writes[0]!.data);

    const big = 'a'.repeat(MAX_COMMAND_OUTPUT_BYTES + 5000);
    t.emitData('s1', big);
    t.emitData('s1', '\x1b]7717;ssh-central;' + token + ';0\x07');

    const result = await promise;
    expect(result.success).toBe(true);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.output, 'utf8')).toBeLessThanOrEqual(MAX_COMMAND_OUTPUT_BYTES);
  });

  it('bricht bei Timeout mit Ctrl+C ab und liefert einen Fehler', async () => {
    vi.useFakeTimers();
    const t = makeChannel();
    const promise = runShellCommand(t.channel, 's1', 'sleep 100', 500);
    await flushUntil(() => t.writes.length > 0);

    await vi.advanceTimersByTimeAsync(500);
    const result = await promise;
    expect(result.success).toBe(false);
    expect(result.error).toContain('Timeout');
    expect(t.writes.some((w) => w.data === '\x03')).toBe(true);
  });

  it('meldet ein Session-Ende waehrend eines laufenden Kommandos', async () => {
    const t = makeChannel();
    const promise = runShellCommand(t.channel, 's1', 'sleep 100', 1000);
    await flushUntil(() => t.writes.length > 0);
    t.emitClose('s1', new Error('Verbindung weg'));

    const result = await promise;
    expect(result.success).toBe(false);
    expect(result.error).toBe('Verbindung weg');
  });

  it('primeShellSession richtet die Shell ein und wartet auf den Marker', async () => {
    const t = makeChannel();
    const promise = primeShellSession(t.channel, 's1');
    await flushUntil(() => t.writes.length > 0);
    expect(t.writes).toHaveLength(1);
    t.emitData('s1', 'motd\x1b]7717;ssh-cent');
    t.emitData('s1', 'ral;ready\x07');
    await flushUntil(() => t.writes.length > 1);
    // Zuerst eine Shell ohne Aliasse und Prompt-Hooks, dann Echo und Verlauf aus.
    expect(t.writes[0]!.data).toMatch(/^exec env .*bash --noprofile --norc --noediting.*\n$/);
    const token = tokenOf(t.writes[1]!.data);
    expect(t.writes[1]!.data).toContain('stty -echo');
    t.emitData('s1', `\x1b]7717;ssh-central;${token};0\x07`);
    await expect(promise).resolves.toBeUndefined();
  });

  it('discardTypedInput bricht Getipptes ab und wiederholt bei verlorenem Marker', async () => {
    vi.useFakeTimers();
    const t = makeChannel();
    const promise = discardTypedInput(t.channel, 's1');
    await vi.advanceTimersByTimeAsync(100);
    expect(t.writes[0]!.data).toBe('\x03');
    await vi.advanceTimersByTimeAsync(2_200);
    const retry = t.writes.at(-1)!.data;
    t.emitData('s1', `bash: geheim: command not found\x1b]7717;ssh-central;${tokenOf(retry)};0\x07`);
    await expect(promise).resolves.toBeUndefined();
  });

  it('discardTypedInput gibt auf, wenn die Shell nicht mehr antwortet', async () => {
    vi.useFakeTimers();
    const promise = discardTypedInput(makeChannel().channel, 's1');
    const rejected = expect(promise).rejects.toThrow('antwortet nicht mehr');
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
  });

  it('bleibt auch bei langen Kommandos unter der Zeilengrenze des Terminals', () => {
    const lines = buildShellCommand("€'".repeat(5000), 'aa').split('\n');
    expect(Math.max(...lines.map((line) => Buffer.byteLength(line)))).toBeLessThan(4096);
  });

  it.skipIf(process.platform === 'win32')('Syntaxfehler und reine Kommentare liefern sofort ein Ergebnis', () => {
    const codeOf = (command: string) => {
      const { stdout } = spawnSync('sh', ['-s'], { input: buildShellCommand(command, 'aa'), encoding: 'utf8' });
      return extractShellResult(stdout, 'aa')?.exitCode;
    };
    expect(codeOf('echo a)')).toBeGreaterThan(0);
    expect(codeOf('echo "offen')).toBeGreaterThan(0);
    expect(codeOf('# nur ein Kommentar')).toBe(0);
  });

  it('formatCommandLine entfernt Steuerzeichen aus der Anzeige', () => {
    const line = formatCommandLine('echo a\x1b]0;boese\x07\nls\t-l\n');
    expect(line).toBe('\r\n\x1b[1;36m$ echo a ]0;boese \r\n  ls -l\x1b[0m\r\n');
  });

  it('formatSessionNotice nennt das Plugin in beiden Sprachen', () => {
    expect(formatSessionNotice('mcp', true)).toContain('Session von mcp.');
    expect(formatSessionNotice('mcp', false)).toContain('Session of mcp.');
  });

  it.skipIf(process.platform === 'win32')('Ausgabe und Exit-Code stimmen in einer echten Shell', () => {
    const script = [buildShellCommand('cat </dev/null', 'aa'), buildShellCommand('printf x; (exit 5)', 'bb')].join('');
    const { stdout } = spawnSync('sh', ['-c', 'exec sh -s'], { input: script, encoding: 'utf8' });
    expect(extractShellResult(stdout.slice(stdout.lastIndexOf('x')), 'bb')).toEqual({ exitCode: 5, output: 'x' });
  });
});
