import { describe, it, expect, vi, afterEach } from 'vitest';
import { MAX_COMMAND_OUTPUT_BYTES } from '@ssh-central/ssh-core';
import {
  buildShellCommand,
  extractShellResult,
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
  const match = /__SSH_CENTRAL_'\s+'([0-9a-f]+)'/.exec(written);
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
      "echo hi\nprintf '\\n%s%s__%s\\n' '__SSH_CENTRAL_' 'abc123' \"$?\"\n",
    );
    // Der zusammengesetzte Marker taucht im geschriebenen Text nicht vollstaendig auf.
    expect(line).not.toContain('__SSH_CENTRAL_abc123__');
  });

  it('extractShellResult parst Exit-Code und Ausgabe aus dem Puffer', () => {
    expect(extractShellResult('hallo\r\n__SSH_CENTRAL_tok__0\r\n', 'tok')).toEqual({
      exitCode: 0,
      output: 'hallo',
    });
    expect(extractShellResult('__SSH_CENTRAL_tok__7\n', 'tok')).toEqual({ exitCode: 7, output: '' });
    expect(extractShellResult('ohne marker', 'tok')).toBeNull();
    expect(extractShellResult('__SSH_CENTRAL_tok__', 'tok')).toBeNull();
  });

  it('fuehrt ein Kommando aus und liefert Ausgabe + Exit-Code', async () => {
    const t = makeChannel();
    const promise = runShellCommand(t.channel, 's1', 'echo hi', 1000);
    await flushUntil(() => t.writes.length > 0);
    const token = tokenOf(t.writes[0]!.data);

    // Marker absichtlich ueber zwei Chunks verteilt.
    t.emitData('s1', 'hallo\r\n__SSH_CENTRAL_' + token.slice(0, 6));
    t.emitData('s1', token.slice(6) + '__3\r\n');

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
    t.emitData('s1', '\r\n__SSH_CENTRAL_' + token + '__0\r\n');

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
    const token = tokenOf(t.writes[0]!.data);
    expect(t.writes[0]!.data).toContain('stty -echo');
    t.emitData('s1', `\r\n__SSH_CENTRAL_${token}__0\r\n`);
    await expect(promise).resolves.toBeUndefined();
  });
});
