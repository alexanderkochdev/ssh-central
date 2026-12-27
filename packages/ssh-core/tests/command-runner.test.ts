import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CommandRunner, MAX_COMMAND_OUTPUT_BYTES } from '../src/command-runner.js';
import type { ConnectionManager } from '../src/connection-manager.js';
import type { HostConnectionConfig } from '../src/types.js';

/** Event-basierter Stream-Fake (ClientChannel). */
interface MockStream {
  stderr: { emit(name: string, ...args: unknown[]): void };
  emit(name: string, ...args: unknown[]): void;
  write: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
}

function makeEmitter() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const emitter = {
    on(name: string, fn: (...args: unknown[]) => void) {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
      return emitter;
    },
    emit(name: string, ...args: unknown[]) {
      for (const fn of listeners.get(name) ?? []) {
        fn(...args);
      }
    },
  };
  return emitter;
}

function makeStream(): MockStream {
  return { ...makeEmitter(), stderr: makeEmitter(), write: vi.fn(), end: vi.fn() };
}

interface MockClient {
  exec: ReturnType<typeof vi.fn>;
}

function makeClient(stream: MockStream): MockClient {
  return {
    exec: vi.fn((_cmd: string, cb: (err?: Error, s?: MockStream) => void) => cb(undefined, stream)),
  };
}

function makeConnections(client: MockClient, acquireError?: Error): ConnectionManager {
  return {
    acquire: vi.fn(async () => {
      if (acquireError) {
        throw acquireError;
      }
      return client;
    }),
    release: vi.fn(),
  } as unknown as ConnectionManager;
}

function makeConfig(overrides: Partial<HostConnectionConfig> = {}): HostConnectionConfig {
  return { host: 'example.com', port: 22, username: 'root', ...overrides };
}

/** Gibt Mikrotasks ab, bis die Bedingung erfuellt ist (handler-Registrierung abwarten). */
async function flushUntil(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !predicate(); i += 1) {
    await Promise.resolve();
  }
}

describe('CommandRunner', () => {
  let stream: MockStream;
  let client: MockClient;

  beforeEach(() => {
    stream = makeStream();
    client = makeClient(stream);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sammelt stdout/stderr und meldet Erfolg bei Exit-Code 0', async () => {
    const connections = makeConnections(client);
    const runner = new CommandRunner(connections);

    const promise = runner.run('h1', makeConfig(), 'uptime', 1000);
    await flushUntil(() => client.exec.mock.calls.length > 0);
    stream.emit('data', Buffer.from(' 10:00  up 2 days\n'));
    stream.emit('close', 0);

    const result = await promise;
    expect(result).toEqual({ success: true, exitCode: 0, output: ' 10:00  up 2 days\n' });
    expect(connections.acquire).toHaveBeenCalledWith('h1', makeConfig());
    expect(connections.release).toHaveBeenCalledWith('h1', client);
  });

  it('sammelt stdout und stderr in Empfangsreihenfolge, auch bei geteilten Mehrbyte-Zeichen', async () => {
    const runner = new CommandRunner(makeConnections(client));
    const umlaut = Buffer.from('ü\n');

    const promise = runner.run('h1', makeConfig(), 'ls . /gibtsnicht', 1000);
    await flushUntil(() => client.exec.mock.calls.length > 0);
    stream.emit('data', Buffer.from('eins\n'));
    stream.stderr.emit('data', Buffer.from('fehler\n'));
    stream.emit('data', Buffer.from('zwei\n'));
    stream.stderr.emit('data', umlaut.subarray(0, 1));
    stream.stderr.emit('data', umlaut.subarray(1));
    stream.emit('close', 2);

    expect(await promise).toEqual({
      success: false,
      exitCode: 2,
      output: 'eins\nfehler\nzwei\nü\n',
    });
  });

  it('meldet Fehlschlag bei Exit-Code ungleich 0', async () => {
    const connections = makeConnections(client);
    const runner = new CommandRunner(connections);

    const promise = runner.run('h1', makeConfig(), 'false', 1000);
    await flushUntil(() => client.exec.mock.calls.length > 0);
    stream.emit('data', Buffer.from('nope\n'));
    stream.emit('close', 1);

    const result = await promise;
    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.output).toBe('nope\n');
  });

  it('Stream-Fehler liefert eine Fehlermeldung und behaelt die bisherige Ausgabe', async () => {
    const connections = makeConnections(client);
    const runner = new CommandRunner(connections);

    const promise = runner.run('h1', makeConfig(), 'cmd', 1000);
    await flushUntil(() => client.exec.mock.calls.length > 0);
    stream.emit('data', Buffer.from('partial\n'));
    stream.emit('error', new Error('stream kaputt'));

    const result = await promise;
    expect(result.success).toBe(false);
    expect(result.error).toBe('stream kaputt');
    expect(result.output).toBe('partial\n');
  });

  it('exec-Fehler wird als Fehler zurueckgegeben und die Verbindung freigegeben', async () => {
    const failingClient = {
      exec: vi.fn((_cmd: string, cb: (err: Error) => void) => cb(new Error('exec fehlgeschlagen'))),
    };
    const connections = makeConnections(failingClient);
    const runner = new CommandRunner(connections);

    const result = await runner.run('h1', makeConfig(), 'cmd', 1000);
    expect(result.success).toBe(false);
    expect(result.error).toBe('exec fehlgeschlagen');
    expect(connections.release).toHaveBeenCalledWith('h1', failingClient);
  });

  it('Verbindungsfehler wird abgefangen, ohne eine fremde Referenz freizugeben', async () => {
    const connections = makeConnections(client, new Error('connection refused'));
    const runner = new CommandRunner(connections);

    const result = await runner.run('h1', makeConfig(), 'cmd', 1000);
    expect(result.success).toBe(false);
    expect(result.error).toBe('connection refused');
    expect(connections.release).not.toHaveBeenCalled();
  });

  it('kappt riesige Ausgaben am Limit und markiert sie als truncated', async () => {
    const connections = makeConnections(client);
    const runner = new CommandRunner(connections);

    const promise = runner.run('h1', makeConfig(), 'yes', 1000);
    await flushUntil(() => client.exec.mock.calls.length > 0);
    stream.emit('data', Buffer.alloc(MAX_COMMAND_OUTPUT_BYTES + 100, 0x61));
    stream.emit('data', Buffer.from('mehr'));
    stream.emit('close', 0);

    const result = await promise;
    expect(result.success).toBe(true);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.output, 'utf8')).toBe(MAX_COMMAND_OUTPUT_BYTES);
    expect(result.output.endsWith('mehr')).toBe(false);
  });

  it('wendet das Limit auf stdout und stderr gemeinsam an', async () => {
    const runner = new CommandRunner(makeConnections(client));

    const promise = runner.run('h1', makeConfig(), 'cmd', 1000);
    await flushUntil(() => client.exec.mock.calls.length > 0);
    stream.emit('data', Buffer.alloc(MAX_COMMAND_OUTPUT_BYTES - 2, 0x61));
    stream.stderr.emit('data', Buffer.from('bbbb'));
    stream.emit('data', Buffer.from('mehr'));
    stream.emit('close', 0);

    const result = await promise;
    expect(result.truncated).toBe(true);
    expect(result.output).toHaveLength(MAX_COMMAND_OUTPUT_BYTES);
    expect(result.output.endsWith('abb')).toBe(true);
  });

  it('schreibt optionales stdin in den Stream und beendet ihn', async () => {
    const connections = makeConnections(client);
    const runner = new CommandRunner(connections);

    const promise = runner.run('h1', makeConfig(), 'cat', 1000, 'hallo\n');
    await flushUntil(() => client.exec.mock.calls.length > 0);

    expect(stream.write).toHaveBeenCalledWith('hallo\n');
    expect(stream.end).toHaveBeenCalled();
    stream.emit('data', Buffer.from('hallo\n'));
    stream.emit('close', 0);
    const result = await promise;
    expect(result.output).toBe('hallo\n');
  });

  it('Timeout bricht das Kommando ab und beendet den Stream', async () => {
    vi.useFakeTimers();
    const connections = makeConnections(client);
    const runner = new CommandRunner(connections);

    const promise = runner.run('h1', makeConfig(), 'sleep 100', 500);
    await flushUntil(() => client.exec.mock.calls.length > 0);
    vi.advanceTimersByTime(500);
    const result = await promise;

    expect(result.success).toBe(false);
    expect(result.error).toContain('Timeout');
    expect(stream.end).toHaveBeenCalled();
    expect(connections.release).toHaveBeenCalledWith('h1', client);
  });

  it('Timeout behaelt die bis dahin empfangene Ausgabe samt truncated', async () => {
    vi.useFakeTimers();
    const runner = new CommandRunner(makeConnections(client));

    const partial = runner.run('h1', makeConfig(), 'echo teil; sleep 77', 500);
    await flushUntil(() => client.exec.mock.calls.length > 0);
    stream.emit('data', Buffer.from('teil\n'));
    stream.stderr.emit('data', Buffer.from('warnung\n'));
    vi.advanceTimersByTime(500);
    expect(await partial).toEqual({
      success: false,
      output: 'teil\nwarnung\n',
      error: 'Timeout nach 500 ms',
    });

    const flood = runner.run('h1', makeConfig(), 'yes', 500);
    await flushUntil(() => client.exec.mock.calls.length > 1);
    stream.emit('data', Buffer.alloc(MAX_COMMAND_OUTPUT_BYTES + 1, 0x61));
    vi.advanceTimersByTime(500);
    const result = await flood;
    expect(result.truncated).toBe(true);
    expect(result.output).toHaveLength(MAX_COMMAND_OUTPUT_BYTES);
  });

  it('Timeout vor geoeffnetem Kanal liefert eine leere Ausgabe', async () => {
    vi.useFakeTimers();
    const silentClient = { exec: vi.fn() };
    const connections = makeConnections(silentClient);
    const runner = new CommandRunner(connections);

    const promise = runner.run('h1', makeConfig(), 'cmd', 500);
    await flushUntil(() => silentClient.exec.mock.calls.length > 0);
    vi.advanceTimersByTime(500);

    expect(await promise).toEqual({ success: false, output: '', error: 'Timeout nach 500 ms' });
    expect(connections.release).toHaveBeenCalledTimes(1);
  });
});
