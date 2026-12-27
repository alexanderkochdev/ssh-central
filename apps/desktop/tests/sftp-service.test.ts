import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const mocks = vi.hoisted(() => {
  const cmInstances: Array<{
    acquire: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
    getFingerprint: ReturnType<typeof vi.fn>;
    disposeAll: ReturnType<typeof vi.fn>;
  }> = [];
  const engineInstances: Array<{
    list: ReturnType<typeof vi.fn>;
    mkdir: ReturnType<typeof vi.fn>;
    rename: ReturnType<typeof vi.fn>;
    removeFile: ReturnType<typeof vi.fn>;
    removeDirectory: ReturnType<typeof vi.fn>;
    fastGet: ReturnType<typeof vi.fn>;
    fastPut: ReturnType<typeof vi.fn>;
    createFile: ReturnType<typeof vi.fn>;
    stat: ReturnType<typeof vi.fn>;
    readFile: ReturnType<typeof vi.fn>;
    writeFile: ReturnType<typeof vi.fn>;
  }> = [];
  const tmInstances: Array<{
    enqueue: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    cancelAll: ReturnType<typeof vi.fn>;
    all: unknown[];
  }> = [];
  const limiterInstances: Array<{
    setBytesPerSecond: ReturnType<typeof vi.fn>;
    wait: ReturnType<typeof vi.fn>;
  }> = [];
  const openWithMock = vi.fn();
  const temp = { dir: '' };
  return { cmInstances, engineInstances, tmInstances, limiterInstances, openWithMock, temp };
});

vi.mock('@ssh-central/ssh-core', () => {
  class MockConnectionManager {
    acquire = vi.fn();
    release = vi.fn();
    getFingerprint = vi.fn();
    disposeAll = vi.fn();
    constructor() {
      mocks.cmInstances.push(this);
    }
  }
  return { ConnectionManager: MockConnectionManager };
});

vi.mock('@ssh-central/sftp', () => {
  class MockEngine {
    list = vi.fn();
    mkdir = vi.fn();
    rename = vi.fn();
    removeFile = vi.fn();
    removeDirectory = vi.fn();
    fastGet = vi.fn();
    fastPut = vi.fn();
    createFile = vi.fn();
    stat = vi.fn();
    readFile = vi.fn();
    writeFile = vi.fn();
    constructor() {
      mocks.engineInstances.push(this);
    }
  }
  class MockTransferManager {
    enqueue = vi.fn();
    cancel = vi.fn();
    cancelAll = vi.fn();
    all: unknown[] = [];
    constructor() {
      mocks.tmInstances.push(this);
    }
  }
  class MockRateLimiter {
    setBytesPerSecond = vi.fn();
    wait = vi.fn().mockResolvedValue(undefined);
    constructor() {
      mocks.limiterInstances.push(this);
    }
  }
  return { SftpEngine: MockEngine, TransferManager: MockTransferManager, RateLimiter: MockRateLimiter };
});

vi.mock('../src/main/services/openers.js', () => ({
  openWith: mocks.openWithMock,
}));
vi.mock('electron', () => ({ app: { getPath: vi.fn(() => mocks.temp.dir) } }));
vi.mock('electron-log', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
// Echtes Dateisystem; `watch` ist beobachtbar und je Test ersetzbar.
vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof import('node:fs')>();
  return { ...actual, watch: vi.fn(actual.watch) };
});

import { SftpService } from '../src/main/services/sftp-service.js';

function makeService() {
  const getConfig = vi.fn().mockResolvedValue({ host: 'example.com', port: 22, username: 'root' });
  const emit = vi.fn();
  const persist = vi.fn().mockResolvedValue(undefined);
  const persistLast = vi.fn().mockResolvedValue(undefined);
  const getHost = vi.fn().mockReturnValue(undefined);
  const service = new SftpService(getConfig, emit, persist, persistLast, getHost);
  return { service, getConfig, emit, persist, persistLast, getHost };
}

/** Fake-SFTP-Wrapper mit realpath. */
function makeSftp() {
  return {
    realpath: vi.fn((_p: string, cb: (err: Error | undefined, p?: string) => void) => cb(undefined, '/home/user')),
  };
}

/** Fake-Client: sftp() liefert den Fake-Wrapper, on() merkt sich 'close'-Listener, end() ist beobachtbar. */
function makeClient(sftp: ReturnType<typeof makeSftp>) {
  const handlers = new Map<string, Array<(...a: unknown[]) => void>>();
  const client = {
    sftp: vi.fn((cb: (err: Error | undefined, s?: unknown) => void) => cb(undefined, sftp)),
    end: vi.fn(),
    on: vi.fn((name: string, fn: (...a: unknown[]) => void) => {
      const list = handlers.get(name) ?? [];
      list.push(fn);
      handlers.set(name, list);
      return client;
    }),
    /** Test-Hook: loest die 'close'-Listener aus (wird von einem echten ssh2-Client ausgeloest). */
    emitClose: () => {
      for (const fn of handlers.get('close') ?? []) {
        fn();
      }
    },
  };
  return client;
}

beforeEach(() => {
  mocks.cmInstances.length = 0;
  mocks.engineInstances.length = 0;
  mocks.tmInstances.length = 0;
  mocks.limiterInstances.length = 0;
  mocks.openWithMock.mockReset();
  mocks.temp.dir = mkdtempSync(path.join(tmpdir(), 'sftp-service-test-'));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(mocks.temp.dir, { recursive: true, force: true });
});

describe('SftpService', () => {
  it('open oeffnet eine SFTP-Session, persistiert den Fingerprint und liefert Home', async () => {
    const { service, persist } = makeService();
    const client = makeClient(makeSftp());
    mocks.cmInstances[0]!.acquire.mockResolvedValue(client);
    mocks.cmInstances[0]!.getFingerprint.mockReturnValue('SHA256:key');

    const result = await service.open('h1');

    expect(result.handle).toBeTruthy();
    expect(result.home).toBe('/home/user');
    expect(result.startMode).toBe('ask');
    expect(result.bookmarks).toEqual([]);
    expect(mocks.cmInstances[0]!.acquire).toHaveBeenCalledWith('sftp:h1', expect.any(Object));
    expect(persist).toHaveBeenCalledWith('h1', 'SHA256:key');
    expect(mocks.engineInstances).toHaveLength(1);
    expect(mocks.tmInstances).toHaveLength(1);
  });

  it('open uebernimmt Startmodus, Lesezeichen und letzten Standort vom Host', async () => {
    const { service, getHost } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    getHost.mockReturnValue({
      id: 'h1',
      name: 'Web',
      host: 'x',
      port: 22,
      username: 'root',
      authMethod: 'password',
      tags: [],
      secrets: {},
      createdAt: 1,
      updatedAt: 1,
      sftpStartMode: 'last',
      lastSftpDir: '/var/www',
      sftpBookmarks: [{ slug: 'logs', label: 'Logs', description: 'App-Logs', path: '/var/log' }],
    });

    const result = await service.open('h1');

    expect(result.startMode).toBe('last');
    expect(result.lastSftpDir).toBe('/var/www');
    expect(result.bookmarks).toEqual([{ slug: 'logs', label: 'Logs', description: 'App-Logs', path: '/var/log' }]);
  });

  it('persistiert keinen Fingerprint, wenn keiner vorliegt', async () => {
    const { service, persist } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    mocks.cmInstances[0]!.getFingerprint.mockReturnValue(undefined);

    await service.open('h1');
    expect(persist).not.toHaveBeenCalled();
  });

  it('list/mkdir/rename/createFile delegieren an die Engine', async () => {
    const { service } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    const { handle } = await service.open('h1');
    const engine = mocks.engineInstances[0]!;

    engine.list.mockResolvedValue([]);
    await expect(service.list(handle, '/dir')).resolves.toEqual({
      path: '/dir',
      entries: [],
    });

    await service.mkdir(handle, '/new');
    expect(engine.mkdir).toHaveBeenCalledWith('/new');

    await service.rename(handle, '/a', '/b');
    expect(engine.rename).toHaveBeenCalledWith('/a', '/b');

    await service.createFile(handle, '/x.txt');
    expect(engine.createFile).toHaveBeenCalledWith('/x.txt');
  });

  it('hasActiveTransfers beruecksichtigt die Transfers aller Sessions', async () => {
    const { service } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    expect(service.hasActiveTransfers()).toBe(false);
    await service.open('h1');
    await service.open('h2');
    expect(service.hasActiveTransfers()).toBe(false);

    mocks.tmInstances[1]!.all = [{ status: 'queued' }];
    expect(service.hasActiveTransfers()).toBe(true);
  });

  it('remove unterscheidet Datei und Verzeichnis', async () => {
    const { service } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    const { handle } = await service.open('h1');
    const engine = mocks.engineInstances[0]!;

    await service.remove(handle, '/f', false);
    expect(engine.removeFile).toHaveBeenCalledWith('/f');
    await service.remove(handle, '/d', true);
    expect(engine.removeDirectory).toHaveBeenCalledWith('/d');
  });

  it('remove mit recursive=true loescht Verzeichnisse rekursiv von innen nach aussen', async () => {
    const { service } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    const { handle } = await service.open('h1');
    const engine = mocks.engineInstances[0]!;

    engine.list.mockImplementation(async (p: string) => {
      if (p === '/d') {
        return [
          { name: '.', path: '/d/.', isDirectory: true },
          { name: 'f.txt', path: '/d/f.txt', isDirectory: false },
          { name: 'sub', path: '/d/sub', isDirectory: true },
        ];
      }
      if (p === '/d/sub') {
        return [{ name: 'inner.txt', path: '/d/sub/inner.txt', isDirectory: false }];
      }
      return [];
    });

    await service.remove(handle, '/d', true, true);

    expect(engine.removeFile).toHaveBeenCalledWith('/d/f.txt');
    expect(engine.removeFile).toHaveBeenCalledWith('/d/sub/inner.txt');
    expect(engine.removeDirectory).toHaveBeenNthCalledWith(1, '/d/sub');
    expect(engine.removeDirectory).toHaveBeenNthCalledWith(2, '/d');
  });

  it('stat/readFile/writeFile delegieren an die Engine', async () => {
    const { service } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    const { handle } = await service.open('h1');
    const engine = mocks.engineInstances[0]!;

    engine.stat.mockResolvedValue({
      isDirectory: () => false,
      size: 3,
      mode: 0o644,
      mtime: 1_700_000_000,
    });
    await expect(service.stat(handle, '/etc/hosts')).resolves.toEqual({
      name: 'hosts',
      path: '/etc/hosts',
      isDirectory: false,
      size: 3,
      mode: 0o644,
      modifiedAt: 1_700_000_000_000,
    });

    engine.readFile.mockResolvedValue('abc');
    await expect(service.readFile(handle, '/a.txt')).resolves.toBe('abc');
    expect(engine.readFile).toHaveBeenCalledWith('/a.txt', 'utf8');

    await service.writeFile(handle, '/a.bin', 'YWJj', 'base64');
    expect(engine.writeFile).toHaveBeenCalledWith('/a.bin', 'YWJj', 'base64');
  });

  it('list mit trackLastPath=false aendert den letzten Standort nicht', async () => {
    const { service, persistLast } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    const { handle } = await service.open('h1');
    mocks.engineInstances[0]!.list.mockResolvedValue([]);

    await service.list(handle, '/var/log', false);
    service.close(handle);

    expect(persistLast).not.toHaveBeenCalled();
  });

  it('upload/download reihen in die TransferQueue ein und emittieren Fortschritt', async () => {
    const { service } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    const { handle } = await service.open('h1');
    const tm = mocks.tmInstances[0]!;

    const transfer = { id: 'tr1', direction: 'upload' };
    tm.enqueue.mockReturnValue(transfer);
    expect(service.upload(handle, '/l', '/r')).toBe(transfer);
    expect(tm.enqueue).toHaveBeenCalledWith(
      'upload',
      '/l',
      '/r',
      expect.objectContaining({ onUpdate: expect.any(Function) }),
    );

    expect(service.download(handle, '/l2', '/r2')).toBe(transfer);
    expect(tm.enqueue).toHaveBeenCalledWith('download', '/l2', '/r2', expect.anything());
  });

  it('close stoppt Transfers und gibt die Verbindung frei; require wirft danach', async () => {
    const { service } = makeService();
    const client = makeClient(makeSftp());
    mocks.cmInstances[0]!.acquire.mockResolvedValue(client);
    const { handle } = await service.open('h1');

    service.close(handle);
    expect(mocks.tmInstances[0]!.cancelAll).toHaveBeenCalled();
    // Nicht client.end(): bei zwei SFTP-Fenstern zum gleichen Host wuerde das die
    // gemeinsame Verbindung der anderen Session mitkappen.
    expect(client.end).not.toHaveBeenCalled();
    expect(mocks.cmInstances[0]!.release).toHaveBeenCalledWith('sftp:h1');
    await expect(service.list(handle, '/')).rejects.toThrow('SFTP-Session nicht gefunden');
  });

  it('close persistiert das zuletzt angezeigte Verzeichnis als letzten Standort', async () => {
    const { service, persistLast } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    const { handle } = await service.open('h1');
    mocks.engineInstances[0]!.list.mockResolvedValue([]);

    await service.list(handle, '/var/www');
    service.close(handle);

    // Fire-and-forget: sofortiger Call im close. Erwartung: /var/www (zuletzt gelistet).
    expect(persistLast).toHaveBeenCalledWith('h1', '/var/www');
  });

  it('close persistiert keinen letzten Standort, wenn nur Home angezeigt wurde', async () => {
    const { service, persistLast } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    const { handle } = await service.open('h1');
    mocks.engineInstances[0]!.list.mockResolvedValue([]);
    // Navigieren zurueck ins Home: list('/home/user') == home -> kein Persist.
    await service.list(handle, '/home/user');
    service.close(handle);
    expect(persistLast).not.toHaveBeenCalled();
  });

  it('open gibt die Verbindung frei, wenn das SFTP-Subsystem fehlschlaegt', async () => {
    const { service } = makeService();
    const client = {
      sftp: vi.fn((cb: (err: Error) => void) => cb(new Error('sftp unavailable'))),
      end: vi.fn(),
      on: vi.fn(),
    };
    mocks.cmInstances[0]!.acquire.mockResolvedValue(client);

    await expect(service.open('h1')).rejects.toThrow('sftp unavailable');
    expect(mocks.cmInstances[0]!.release).toHaveBeenCalledWith('sftp:h1');
  });

  it('emittiert connectionClosed, wenn die Verbindung mit offenen Handles endet', async () => {
    const { service, emit } = makeService();
    const client = makeClient(makeSftp());
    mocks.cmInstances[0]!.acquire.mockResolvedValue(client);
    const { handle } = await service.open('h1');
    emit.mockClear();

    client.emitClose();

    expect(emit).toHaveBeenCalledWith({ type: 'connectionClosed', hostId: 'h1' });
    // Das Handle wurde aufgeraeumt -> weitere Nutzung wirft.
    await expect(service.list(handle, '/')).rejects.toThrow('SFTP-Session nicht gefunden');
  });

  it('emittiert kein connectionClosed, wenn keine offenen Handles mehr existieren', async () => {
    const { service, emit } = makeService();
    const client = makeClient(makeSftp());
    mocks.cmInstances[0]!.acquire.mockResolvedValue(client);
    const { handle } = await service.open('h1');
    service.close(handle);
    emit.mockClear();

    client.emitClose();

    expect(emit).not.toHaveBeenCalled();
  });

  it('openRemoteFile laedt in den Temp-Ordner, ueberwacht und oeffnet', async () => {
    const { service } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    const { handle } = await service.open('h1');
    const engine = mocks.engineInstances[0]!;
    engine.fastGet.mockResolvedValue(undefined);

    await service.openRemoteFile(handle, '/docs/readme.md', 'default');
    expect(engine.fastGet).toHaveBeenCalledWith('/docs/readme.md', expect.stringContaining('readme.md'));
    expect(mocks.openWithMock).toHaveBeenCalled();
    await service.dispose();
  });

  it('dispose schliesst alle Transfers und Verbindungen', async () => {
    const { service } = makeService();
    mocks.cmInstances[0]!.acquire.mockResolvedValue(makeClient(makeSftp()));
    await service.open('h1');

    await service.dispose();
    expect(mocks.tmInstances[0]!.cancelAll).toHaveBeenCalled();
    expect(mocks.cmInstances[0]!.disposeAll).toHaveBeenCalled();
  });

  it('setBandwidth begrenzt Upload/Download ueber die Rate-Limiter', () => {
    const { service } = makeService();
    service.setBandwidth(10, 20);
    const [up, down] = mocks.limiterInstances;
    expect(up).toBeTruthy();
    expect(down).toBeTruthy();
    expect(up!.setBytesPerSecond).toHaveBeenCalledWith(10 * 1024 * 1024);
    expect(down!.setBytesPerSecond).toHaveBeenCalledWith(20 * 1024 * 1024);
  });
});

describe('SftpService: extern geoeffnete Dateien', () => {
  const remotePath = '/docs/readme.md';

  /** Oeffnet eine Remote-Datei und ahmt den Server nach: `uploads` sind die angekommenen Staende. */
  async function openEdit({ realWatch = false } = {}) {
    let onChange: (event: string, filename: string | null) => void = () => undefined;
    const watcher = { on: vi.fn(), close: vi.fn() };
    if (!realWatch) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vi.mocked(watch).mockImplementationOnce(((_dir: string, listener: typeof onChange) => {
        onChange = listener;
        return watcher;
      }) as never);
    }
    const { service, emit } = makeService();
    const client = makeClient(makeSftp());
    const connections = mocks.cmInstances[0]!;
    connections.acquire.mockResolvedValue(client);
    const { handle } = await service.open('h1');
    const engine = mocks.engineInstances[0]!;
    engine.fastGet.mockImplementation(async (_remote: string, local: string) => writeFileSync(local, 'v0'));
    const uploads: string[] = [];
    engine.fastPut.mockImplementation(async (local: string) => {
      uploads.push(readFileSync(local, 'utf8'));
    });
    await service.openRemoteFile(handle, remotePath, 'default');
    const localPath = mocks.openWithMock.mock.calls[0]![0] as string;
    const save = (content: string) => {
      writeFileSync(localPath, content);
      onChange('change', path.basename(localPath));
    };
    /** Speichert wie viele Editoren: daneben schreiben, dann umbenennen. */
    const saveAtomic = (content: string) => {
      writeFileSync(`${localPath}.tmp`, content);
      renameSync(`${localPath}.tmp`, localPath);
    };
    const failure = (error?: string) => ({ type: 'remoteEditFailed', remotePath, localPath, error });
    return {
      service,
      emit,
      client,
      connections,
      handle,
      engine,
      uploads,
      localPath,
      save,
      saveAtomic,
      failure,
      watcher,
      notify: () => onChange('rename', null),
    };
  }

  /** Ein von Hand abschliessbarer Upload. */
  function deferUpload(engine: (typeof mocks.engineInstances)[number]) {
    let finish!: () => void;
    let fail!: (err: Error) => void;
    engine.fastPut.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    return { finish: () => finish(), fail: (err: Error) => fail(err) };
  }

  const settle = () => vi.advanceTimersByTimeAsync(800);

  it('legt je Datei einen eigenen Ordner mit dem Originalnamen an', async () => {
    const { service, handle, localPath } = await openEdit();
    await service.openRemoteFile(handle, '/other/readme.md', 'default');
    const second = mocks.openWithMock.mock.calls[1]![0] as string;

    expect(path.basename(localPath)).toBe('readme.md');
    expect(path.basename(second)).toBe('readme.md');
    expect(path.dirname(second)).not.toBe(path.dirname(localPath));
    await service.dispose();
  });

  it('laedt auch das zweite Speichern per Umbenennen hoch (echter Watcher)', async () => {
    const { service, uploads, saveAtomic } = await openEdit({ realWatch: true });

    saveAtomic('version 1');
    await vi.waitFor(() => expect(uploads.at(-1)).toBe('version 1'), { timeout: 8000 });
    saveAtomic('version 2!');
    await vi.waitFor(() => expect(uploads.at(-1)).toBe('version 2!'), { timeout: 8000 });

    await service.dispose();
  });

  it('laedt eine Aenderung waehrend eines laufenden Uploads danach hoch', async () => {
    const { engine, uploads, save } = await openEdit();
    const first = deferUpload(engine);
    save('eins');
    await settle();
    save('zwei!');
    await settle();
    expect(engine.fastPut).toHaveBeenCalledTimes(1);

    first.finish();
    await settle();

    expect(uploads).toEqual(['zwei!']);
  });

  it('meldet nichts, wenn die Datei beim Umbenennen kurz fehlt', async () => {
    const { engine, emit, localPath, notify } = await openEdit();
    rmSync(localPath);
    notify();
    await settle();

    expect(engine.fastPut).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('meldet einen fehlgeschlagenen Upload und behaelt die lokale Fassung', async () => {
    const { service, connections, handle, engine, emit, localPath, save, failure } = await openEdit();
    engine.fastPut.mockRejectedValue(new Error('Permission denied'));
    save('neu!');
    await settle();
    expect(emit).toHaveBeenCalledWith(failure('Permission denied'));

    service.close(handle);
    await settle();

    expect(connections.release).toHaveBeenCalledTimes(1);
    expect(readFileSync(localPath, 'utf8')).toBe('neu!');
  });

  it('close direkt nach dem Speichern laedt erst hoch, gibt dann genau einmal frei und raeumt auf', async () => {
    const { service, connections, handle, engine, emit, localPath, save, watcher } = await openEdit();
    const upload = deferUpload(engine);
    save('neu!');
    service.close(handle);
    service.close(handle);
    await settle();

    expect(watcher.close).toHaveBeenCalled();
    expect(mocks.tmInstances[0]!.cancelAll).toHaveBeenCalled();
    expect(engine.fastPut).toHaveBeenCalledWith(localPath, remotePath);
    expect(connections.release).not.toHaveBeenCalled();

    upload.finish();
    await settle();

    expect(connections.release).toHaveBeenCalledTimes(1);
    expect(existsSync(path.dirname(localPath))).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });

  it('close ohne Aenderung laedt nichts hoch und raeumt auf', async () => {
    const { service, connections, handle, engine } = await openEdit();
    service.close(handle);
    await settle();

    expect(engine.fastPut).not.toHaveBeenCalled();
    expect(connections.release).toHaveBeenCalledTimes(1);
    expect(readdirSync(mocks.temp.dir)).toEqual([]);
  });

  it('dispose meldet eine nicht hochgeladene Aenderung und behaelt sie, sonst raeumt es auf', async () => {
    const { service, handle, engine, emit, localPath, save, failure } = await openEdit();
    vi.mocked(watch).mockImplementationOnce((() => ({ on: vi.fn(), close: vi.fn() })) as never);
    await service.openRemoteFile(handle, '/docs/unchanged.md', 'default');
    save('neu!');
    await service.dispose();
    await settle();

    expect(engine.fastPut).not.toHaveBeenCalled();
    expect(emit.mock.calls).toEqual([[failure()]]);
    expect(readdirSync(mocks.temp.dir)).toEqual([path.basename(path.dirname(localPath))]);
    expect(readFileSync(localPath, 'utf8')).toBe('neu!');
  });

  it('Verbindungsabbruch waehrend des abschliessenden Uploads meldet genau einen Fehler', async () => {
    const { service, client, connections, handle, engine, emit, localPath, save, failure } = await openEdit();
    const upload = deferUpload(engine);
    save('neu!');
    service.close(handle);
    client.emitClose();
    upload.fail(new Error('No response from server'));
    await settle();

    expect(emit.mock.calls).toEqual([[failure()]]);
    expect(connections.release).toHaveBeenCalledTimes(1);
    expect(existsSync(localPath)).toBe(true);
  });

  it('raeumt auf, wenn das Fenster waehrend des Herunterladens geschlossen wird', async () => {
    const { service, handle, engine, localPath } = await openEdit();
    engine.fastGet.mockImplementationOnce(async (_remote: string, local: string) => {
      writeFileSync(local, 'v0');
      service.close(handle);
    });

    await expect(service.openRemoteFile(handle, '/docs/b.md', 'default')).rejects.toThrow('nicht gefunden');
    await settle();
    expect(existsSync(localPath)).toBe(false);
    expect(readdirSync(mocks.temp.dir)).toEqual([]);
  });
});
