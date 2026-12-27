import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, open, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TransferInfo } from '@ssh-central/ipc-contracts';
import { TransferManager } from '../src/transfer-manager.js';

// Unveraendertes open(), nur beobachtbar (Pruefung auf geschlossene Handles).
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});

const CONTENT = 'a'.repeat(64 * 1024);
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sftp-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface MockSftp {
  open: ReturnType<typeof vi.fn>;
  read: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  stat: ReturnType<typeof vi.fn>;
  /** Gibt alle geschriebenen (pos, buf)-Paare zurueck (fuer Upload). */
  written: () => Map<number, Buffer>;
  /** Wechselt auf Auto-Resolve und loest alle bisher offenen Writes auf (fuer Abort-Test). */
  resolveWrites: () => void;
}

/** Baut einen ssh2-SFTP-Mock mit pipelined read/write/close/open/stat. */
function makeSftp(
  opts: {
    downloadSource?: Buffer;
    manualWrite?: boolean;
    /** Obergrenze je Read (Server mit kurzen Reads). */
    maxRead?: number;
    /** Von stat gemeldete Groesse, falls sie vom Inhalt abweicht. */
    statSize?: number;
  } = {},
): MockSftp {
  const writes = new Map<number, Buffer>();
  const pending: Array<(e?: Error) => void> = [];
  let mode: 'auto' | 'manual' = opts.manualWrite ? 'manual' : 'auto';

  const sftp: MockSftp = {
    open: vi.fn((...args: unknown[]) => {
      const cb = args[args.length - 1] as (e: Error | null, h: Buffer) => void;
      cb(null, Buffer.from('handle'));
    }),
    read: vi.fn((_handle, buf, off, len, pos, cb) => {
      const src = opts.downloadSource;
      const cb2 = cb as (e: Error | null, n: number) => void;
      if (!src || pos >= src.length) {
        return cb2(null, 0);
      }
      const n = Math.min(len, src.length - pos, opts.maxRead ?? len);
      buf.subarray(off, off + n).set(src.subarray(pos, pos + n));
      cb2(null, n);
    }),
    write: vi.fn((_handle, buf, off, len, pos, cb) => {
      const cb2 = cb as (e?: Error) => void;
      writes.set(pos as number, Buffer.from(buf.subarray(off, off + len)));
      if (mode === 'manual') {
        pending.push(cb2);
      } else {
        cb2();
      }
    }),
    close: vi.fn((_handle, cb) => cb(null)),
    stat: vi.fn((_p, cb) => cb(null, { size: opts.statSize ?? opts.downloadSource?.length ?? CONTENT.length })),
    written: () => writes,
    resolveWrites: () => {
      mode = 'auto';
      const drain = pending.splice(0);
      for (const cb of drain) {
        cb();
      }
    },
  };

  return sftp;
}

/** Baut die uebertragene Remote-Datei aus den (pos, buf)-Paaren zusammen. */
function assembled(writes: Map<number, Buffer>): Buffer {
  const positions = [...writes.keys()].sort((a, b) => a - b);
  return Buffer.concat(positions.map((p) => writes.get(p)!));
}

describe('TransferManager (Pipelining)', () => {
  it('laedt eine Datei hoch (Upload) mit Fortschritt + done', async () => {
    const src = join(dir, 'src.txt');
    await writeFile(src, CONTENT);

    const sftp = makeSftp();
    const manager = new TransferManager(sftp as never, 1);
    const updates: TransferInfo[] = [];

    manager.enqueue('upload', src, '/remote/dst.txt', { onUpdate: (u) => updates.push(u) });

    await vi.waitFor(() => {
      expect(updates.some((u) => u.status === 'done')).toBe(true);
    }, { timeout: 3000 });

    expect(assembled(sftp.written()).toString()).toBe(CONTENT);
    const done = updates.find((u) => u.status === 'done')!;
    expect(done.totalBytes).toBe(CONTENT.length);
    expect(done.transferredBytes).toBe(CONTENT.length);
  });

  it('laedt eine Datei herunter (Download) in die lokale Datei', async () => {
    const dst = join(dir, 'dst.txt');
    const sftp = makeSftp({ downloadSource: Buffer.from(CONTENT) });
    const manager = new TransferManager(sftp as never, 1);
    const updates: TransferInfo[] = [];

    manager.enqueue('download', dst, '/remote/src.txt', { onUpdate: (u) => updates.push(u) });

    await vi.waitFor(() => {
      expect(updates.some((u) => u.status === 'done')).toBe(true);
    }, { timeout: 3000 });

    expect(await readFile(dst, 'utf8')).toBe(CONTENT);
  });

  it('bricht einen wartenden (gequeueten) Transfer ab', async () => {
    const src = join(dir, 'src.txt');
    await writeFile(src, CONTENT);

    const sftp = makeSftp();
    const manager = new TransferManager(sftp as never, 1);
    const updates: TransferInfo[] = [];

    const first = manager.enqueue('upload', src, '/a', { onUpdate: (u) => updates.push(u) });
    const second = manager.enqueue('upload', src, '/b', { onUpdate: (u) => updates.push(u) });

    manager.cancel(second.id);

    await vi.waitFor(() => {
      expect(updates.some((u) => u.id === first.id && u.status === 'done')).toBe(true);
    }, { timeout: 3000 });

    expect(updates.some((u) => u.id === second.id && u.status === 'canceled')).toBe(true);
    expect(updates.filter((u) => u.id === second.id && u.status === 'running')).toHaveLength(0);
  });

  it('respektiert maxConcurrent (2. Transfer wartet in der Queue)', async () => {
    const src = join(dir, 'src.txt');
    void writeFile(src, CONTENT);

    const sftp = makeSftp();
    const manager = new TransferManager(sftp as never, 1);
    const firstUpdates: TransferInfo[] = [];
    const secondUpdates: TransferInfo[] = [];

    const first = manager.enqueue('upload', src, '/a', { onUpdate: (u) => firstUpdates.push(u) });
    expect(firstUpdates[0]?.status).toBe('running');

    const second = manager.enqueue('upload', src, '/b', { onUpdate: (u) => secondUpdates.push(u) });
    expect(secondUpdates).toHaveLength(0);
    expect(manager.all.find((i) => i.id === second.id)?.status).toBe('queued');
    expect(manager.all.find((i) => i.id === first.id)?.status).toBe('running');
  });

  it('bricht einen laufenden Transfer per Abort ab (canceled)', async () => {
    const src = join(dir, 'src.txt');
    await writeFile(src, CONTENT);

    const sftp = makeSftp({ manualWrite: true });
    const manager = new TransferManager(sftp as never, 1);
    const updates: TransferInfo[] = [];

    const first = manager.enqueue('upload', src, '/a', { onUpdate: (u) => updates.push(u) });

    await vi.waitFor(() => {
      expect(updates.some((u) => u.id === first.id && u.status === 'running')).toBe(true);
    }, { timeout: 3000 });

    // Abbruch anfordern, dann laufende Writes normal abschliessen lassen -> canceled.
    manager.cancel(first.id);
    sftp.resolveWrites();

    await vi.waitFor(() => {
      expect(updates.some((u) => u.id === first.id && u.status === 'canceled')).toBe(true);
    }, { timeout: 3000 });
  });
});

describe('TransferManager (Integritaet)', () => {
  const DATA = Buffer.from(Array.from({ length: 100_000 }, (_, i) => i % 251));

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Startet einen Transfer und wartet auf den Endstatus. */
  async function transfer(
    manager: TransferManager,
    direction: 'upload' | 'download',
    localPath: string,
  ): Promise<TransferInfo> {
    let last: TransferInfo | undefined;
    manager.enqueue(direction, localPath, '/remote/file', { onUpdate: (u) => (last = u) });
    await vi.waitFor(() => expect(['done', 'error', 'canceled']).toContain(last?.status), { timeout: 3000 });
    return last!;
  }

  /** Prototyp der FileHandle-Klasse (nicht exportiert), um lokale Zugriffe zu beobachten. */
  async function fileHandlePrototype(path: string) {
    const fh = await open(path, 'r');
    await fh.close();
    return Object.getPrototypeOf(fh) as typeof fh;
  }

  it('laesst die Remote-Datei unveraendert, wenn die lokale Quelle nicht lesbar ist', async () => {
    const sftp = makeSftp();
    const end = await transfer(new TransferManager(sftp as never), 'upload', join(dir, 'fehlt.bin'));

    expect(end.status).toBe('error');
    expect(sftp.open).not.toHaveBeenCalled();
  });

  it('schliesst die lokale Quelle, wenn die Remote-Datei nicht geoeffnet werden kann', async () => {
    const src = join(dir, 'src.bin');
    await writeFile(src, DATA);
    vi.mocked(open).mockClear();
    const sftp = makeSftp();
    sftp.open.mockImplementation((...args: unknown[]) => {
      (args[args.length - 1] as (e: Error) => void)(new Error('Permission denied'));
    });
    const end = await transfer(new TransferManager(sftp as never), 'upload', src);

    expect(end).toMatchObject({ status: 'error', error: 'Permission denied' });
    const local = (await vi.mocked(open).mock.results[0]!.value) as Awaited<ReturnType<typeof open>>;
    expect(local.fd).toBe(-1); // -1 = geschlossen
    expect(sftp.close).not.toHaveBeenCalled();
  });

  it.each([
    ['bekannter', undefined],
    ['unbekannter', 0],
  ])('liest kurze Remote-Reads bei %s Groesse nach', async (_name, statSize) => {
    const dst = join(dir, 'dst.bin');
    const sftp = makeSftp({ downloadSource: DATA, maxRead: 20_000, statSize });
    const end = await transfer(new TransferManager(sftp as never), 'download', dst);

    expect(end).toMatchObject({ status: 'done', transferredBytes: DATA.length });
    expect((await readFile(dst)).equals(DATA)).toBe(true);
  });

  it('liest kurze lokale Reads nach', async () => {
    const src = join(dir, 'src.bin');
    await writeFile(src, DATA);
    const proto = await fileHandlePrototype(src);
    const read = proto.read as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(proto, 'read').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const [buf, off, len, pos] = args;
      return read.call(this, buf, off, Math.min(len as number, 20_000), pos);
    } as never);
    const sftp = makeSftp();
    const end = await transfer(new TransferManager(sftp as never), 'upload', src);

    expect(end.status).toBe('done');
    expect(assembled(sftp.written()).equals(DATA)).toBe(true);
  });

  it('meldet error, wenn die Quelle vor der erwarteten Groesse endet', async () => {
    const sftp = makeSftp({ downloadSource: DATA, statSize: DATA.length + 50_000 });
    const end = await transfer(new TransferManager(sftp as never), 'download', join(dir, 'dst.bin'));

    expect(end.status).toBe('error');
    expect(end.error).toContain('100000 von 150000 Bytes');
  });

  it('uebertraegt bei wachsender Quelle nur die anfangs ermittelten Bytes', async () => {
    const dst = join(dir, 'dst.bin');
    const sftp = makeSftp({ downloadSource: DATA, statSize: 70_000 });
    const end = await transfer(new TransferManager(sftp as never), 'download', dst);

    expect(end.status).toBe('done');
    expect((await readFile(dst)).equals(DATA.subarray(0, 70_000))).toBe(true);
  });

  it('uebertraegt leere Dateien in beide Richtungen', async () => {
    const src = join(dir, 'leer.bin');
    const dst = join(dir, 'dst.bin');
    await writeFile(src, '');
    const sftp = makeSftp({ downloadSource: Buffer.alloc(0) });
    const manager = new TransferManager(sftp as never);

    expect((await transfer(manager, 'upload', src)).status).toBe('done');
    expect((await transfer(manager, 'download', dst)).status).toBe('done');
    expect(await readFile(dst)).toHaveLength(0);
  });

  it('bleibt bei Abbruch waehrend des Nachlesens canceled', async () => {
    const sftp = makeSftp({ downloadSource: DATA, maxRead: 20_000 });
    const manager = new TransferManager(sftp as never, 1, 1);
    const read = sftp.read.getMockImplementation() as (...args: unknown[]) => void;
    sftp.read.mockImplementation((...args: unknown[]) => {
      manager.cancelAll();
      read(...args);
    });
    const end = await transfer(manager, 'download', join(dir, 'dst.bin'));

    expect(end.status).toBe('canceled');
    expect(sftp.read).toHaveBeenCalledTimes(1);
  });

  it('zaehlt nachgelesene Bytes im Download-Limit nicht doppelt', async () => {
    const wait = vi.fn((_bytes: number) => Promise.resolve());
    const sftp = makeSftp({ downloadSource: DATA, maxRead: 20_000 });
    const manager = new TransferManager(sftp as never, 1, 4, undefined, { wait } as never);
    const end = await transfer(manager, 'download', join(dir, 'dst.bin'));

    expect(end.status).toBe('done');
    expect(wait.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0)).toBe(DATA.length);
  });
});
