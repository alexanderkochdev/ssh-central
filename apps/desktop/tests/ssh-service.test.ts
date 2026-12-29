import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { HostConnectionConfig, TerminalSession } from '@ssh-central/ssh-core';

// Mocke die ssh-core-Module (ConnectionManager/SessionManager), damit SshService nur die
// Orchestrierung testet - echte ssh2-Verbindungen sind bereits in ssh-core abgedeckt.
const { cmInstances, smInstances, rrInstances } = vi.hoisted(() => {
  const cmInstances: Array<{
    getFingerprint: ReturnType<typeof vi.fn>;
    acquire: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
    disposeAll: ReturnType<typeof vi.fn>;
  }> = [];
  const smInstances: Array<{
    open: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    closeAll: ReturnType<typeof vi.fn>;
  }> = [];
  const rrInstances: Array<{ run: ReturnType<typeof vi.fn> }> = [];
  return { cmInstances, smInstances, rrInstances };
});

vi.mock('@ssh-central/ssh-core', () => {
  class MockConnectionManager {
    getFingerprint = vi.fn();
    acquire = vi.fn();
    release = vi.fn();
    disposeAll = vi.fn();
    constructor() {
      cmInstances.push(this);
    }
  }
  class MockSessionManager {
    open = vi.fn();
    close = vi.fn();
    resize = vi.fn();
    closeAll = vi.fn();
    constructor() {
      smInstances.push(this);
    }
  }
  class MockCommandRunner {
    run = vi.fn();
    constructor() {
      rrInstances.push(this);
    }
  }
  return {
    ConnectionManager: MockConnectionManager,
    SessionManager: MockSessionManager,
    CommandRunner: MockCommandRunner,
  };
});

import { SshService } from '../src/main/services/ssh-service.js';

function makeTerminal(id = 't1'): TerminalSession & {
  emitData(chunk: Buffer): void;
  emitClose(err?: Error): void;
} {
  const data: Array<(chunk: Buffer) => void> = [];
  const close: Array<(err?: Error) => void> = [];
  const error: Array<(err: Error) => void> = [];
  return {
    id,
    hostId: 'h1',
    write: vi.fn(),
    resize: vi.fn(),
    close: vi.fn(),
    onData: vi.fn((fn) => {
      data.push(fn);
      return () => {};
    }),
    onClose: vi.fn((fn) => {
      close.push(fn);
      return () => {};
    }),
    onError: vi.fn((fn) => {
      error.push(fn);
      return () => {};
    }),
    // test-Hook, um Listener auszuloesen:
    emitData: (chunk: Buffer) => data.forEach((fn) => fn(chunk)),
    emitClose: (err?: Error) => close.forEach((fn) => fn(err)),
  } as TerminalSession & { emitData(chunk: Buffer): void; emitClose(err?: Error): void };
}

const config: HostConnectionConfig = { host: 'example.com', port: 22, username: 'root' };

function makeService() {
  const getConfig = vi.fn().mockResolvedValue(config);
  const emit = vi.fn();
  const persist = vi.fn().mockResolvedValue(undefined);
  const service = new SshService(getConfig, emit, persist);
  return { service, getConfig, emit, persist, cm: cmInstances[0]!, sm: smInstances[0]!, rr: rrInstances[0]! };
}

beforeEach(() => {
  cmInstances.length = 0;
  smInstances.length = 0;
  rrInstances.length = 0;
});

describe('SshService', () => {
  it('connect oeffnet eine Session, persistiert den Fingerprint und emittet sessionCreated', async () => {
    const terminal = makeTerminal();
    const { service, emit, persist, cm, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    cm.getFingerprint.mockReturnValue('SHA256:abc');

    const info = await service.connect('h1');

    expect(sm.open).toHaveBeenCalledWith('h1', config, 80, 24, undefined);
    expect(persist).toHaveBeenCalledWith('h1', 'SHA256:abc');
    expect(info).toMatchObject({ id: 't1', hostId: 'h1', status: 'connected', title: 'root@example.com' });
    expect(emit).toHaveBeenCalledWith({ type: 'sessionCreated', session: info });
    expect(service.listSessions()).toHaveLength(1);
  });

  it('persistiert keinen Fingerprint, wenn keiner vorliegt', async () => {
    const { service, persist, cm, sm } = makeService();
    sm.open.mockResolvedValue(makeTerminal());
    cm.getFingerprint.mockReturnValue(undefined);

    await service.connect('h1');
    expect(persist).not.toHaveBeenCalled();
  });

  it('write/resize/disconnect delegieren an Session bzw. Terminal', async () => {
    const terminal = makeTerminal();
    const { service, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    const info = await service.connect('h1');

    service.write(info.id, 'ls\n');
    expect(terminal.write).toHaveBeenCalledWith('ls\n');

    service.resize(info.id, 120, 40);
    expect(sm.resize).toHaveBeenCalledWith(info.id, 120, 40);

    service.disconnect(info.id);
    expect(sm.close).toHaveBeenCalledWith(info.id);
  });

  it('nimmt Fenster-Eingaben nur bei offener Eingabe an und merkt sie einmalig', async () => {
    const terminal = makeTerminal();
    const { service, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    const { id } = await service.connect('h1');

    service.writeInput(id, 'frei');
    expect(terminal.write).toHaveBeenLastCalledWith('frei');
    expect(service.takeInputFlag(id)).toBe(false);

    service.setInputAllowed(id, false);
    service.writeInput(id, 'gesperrt');
    expect(terminal.write).toHaveBeenCalledTimes(1);

    service.setInputAllowed(id, true);
    service.writeInput(id, 'passwort');
    service.setInputAllowed(id, false);
    expect(terminal.write).toHaveBeenLastCalledWith('passwort');
    expect(service.takeInputFlag(id)).toBe(true);
    expect(service.takeInputFlag(id)).toBe(false);
  });

  it('haelt Zeichen zusammen, die auf zwei Pakete verteilt ankommen', async () => {
    const terminal = makeTerminal();
    const { service, emit, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    const { id } = await service.connect('h1');
    const texts: string[] = [];
    service.onText(id, (text) => texts.push(text));

    const bytes = Buffer.from('ü');
    terminal.emitData(bytes.subarray(0, 1));
    terminal.emitData(bytes.subarray(1));
    expect(texts.join('')).toBe('ü');
    expect(emit).toHaveBeenLastCalledWith({ type: 'sessionData', sessionId: id, data: 'ü' });
  });

  it('show erreicht nur die Anzeige, clearReplay leert sie vor dem ersten Fenster', async () => {
    const terminal = makeTerminal();
    const { service, emit, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    const { id } = await service.connect('h1');

    terminal.emitData(Buffer.from('Einrichtung'));
    service.clearReplay(id);
    service.show(id, '$ ls');
    expect(emit).toHaveBeenCalledWith({ type: 'sessionData', sessionId: id, data: '$ ls' });
    expect(terminal.write).not.toHaveBeenCalled();
    expect(service.attach(id)).toBe('$ ls');
  });

  it('onData streamt Daten an den Renderer', async () => {
    const terminal = makeTerminal();
    const { service, emit, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    const info = await service.connect('h1');

    terminal.emitData(Buffer.from('hello'));
    expect(emit).toHaveBeenCalledWith({ type: 'sessionData', sessionId: info.id, data: 'hello' });
  });

  it('onClose emittet sessionStatus + sessionClosed und raeumt auf', async () => {
    const terminal = makeTerminal();
    const { service, emit, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    const info = await service.connect('h1');

    terminal.emitClose();
    expect(emit).toHaveBeenCalledWith({ type: 'sessionStatus', sessionId: info.id, status: 'closed' });
    expect(emit).toHaveBeenCalledWith({ type: 'sessionClosed', sessionId: info.id });
    expect(service.listSessions()).toHaveLength(0);
  });

  it('onClose mit Fehler setzt Status error', async () => {
    const terminal = makeTerminal();
    const { service, emit, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    const info = await service.connect('h1');

    terminal.emitClose(new Error('kaputt'));
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sessionStatus', status: 'error', error: 'kaputt' }),
    );
    expect(info.status).toBe('error');
  });

  it('dispose schliesst alle Sessions und Verbindungen', async () => {
    const { service, sm, cm } = makeService();
    sm.open.mockResolvedValue(makeTerminal());
    await service.connect('h1');

    await service.dispose();
    expect(sm.closeAll).toHaveBeenCalled();
    expect(cm.disposeAll).toHaveBeenCalled();
  });

  it('nach dispose kommt sessionClosed genau einmal, danach ist connect wieder moeglich', async () => {
    const terminal = makeTerminal();
    const { service, emit, sm } = makeService();
    sm.open.mockResolvedValueOnce(terminal).mockResolvedValueOnce(makeTerminal('t2'));
    await service.connect('h1');

    await service.dispose();
    terminal.emitClose();
    terminal.emitClose();
    const closed = emit.mock.calls.filter((c) => (c[0] as { type?: string })?.type === 'sessionClosed');
    expect(closed).toHaveLength(1);

    const info = await service.connect('h1');
    expect(service.listSessions()).toEqual([info]);
  });

  it('disconnect emittet sessionClosed sofort und raeumt auf (kein Doppel-Event)', async () => {
    const terminal = makeTerminal();
    const { service, emit, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    const info = await service.connect('h1');

    service.disconnect(info.id);

    expect(sm.close).toHaveBeenCalledWith(info.id);
    expect(emit).toHaveBeenCalledWith({ type: 'sessionStatus', sessionId: info.id, status: 'closed' });
    expect(emit).toHaveBeenCalledWith({ type: 'sessionClosed', sessionId: info.id });
    expect(service.listSessions()).toHaveLength(0);

    // Spaeteres Stream-close darf KEIN weiteres sessionClosed ausloesen (Dedup).
    const before = emit.mock.calls.length;
    terminal.emitClose();
    expect(emit.mock.calls.length).toBe(before);
  });

  it('disconnect bei unbekannter Session ist ein No-Op', () => {
    const { service, sm } = makeService();
    service.disconnect('does-not-exist');
    expect(sm.close).not.toHaveBeenCalled();
  });

  it('disconnect bei SYNCHRONEM Stream-close emittiert sessionClosed nur EINMAL', async () => {
    const terminal = makeTerminal();
    const { service, emit, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    const info = await service.connect('h1');

    // Simuliert: stream.end() (in sessions.close) loest das close-Event SYNCHRON aus,
    // d.h. der onClose-Handler laeuft noch waehrend disconnect.
    sm.close.mockImplementation(() => terminal.emitClose());

    service.disconnect(info.id);

    const closed = emit.mock.calls.filter((c) => (c[0] as { type?: string })?.type === 'sessionClosed');
    expect(closed).toHaveLength(1);
  });

  it('verliert keine Ausgabe, waehrend der Fingerprint gespeichert wird', async () => {
    const terminal = makeTerminal();
    const { service, emit, persist, cm, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    cm.getFingerprint.mockReturnValue('SHA256:abc');
    let saved!: () => void;
    persist.mockReturnValue(new Promise<void>((resolve) => (saved = resolve)));

    const connecting = service.connect('h1');
    await vi.waitFor(() => expect(persist).toHaveBeenCalled());
    terminal.emitData(Buffer.from('Willkommen\r\n'));
    terminal.emitData(Buffer.from('$ '));
    saved();
    const info = await connecting;
    terminal.emitData(Buffer.from('ls'));

    expect(emit.mock.calls.map(([event]) => event)).toEqual([
      { type: 'sessionCreated', session: info },
      { type: 'sessionData', sessionId: 't1', data: 'Willkommen\r\n' },
      { type: 'sessionData', sessionId: 't1', data: '$ ' },
      { type: 'sessionData', sessionId: 't1', data: 'ls' },
    ]);
    expect(service.attach('t1')).toBe('Willkommen\r\n$ ls');
  });

  it('endet die Session waehrend der Fingerprint-Speicherung, bleibt sie nicht registriert', async () => {
    const terminal = makeTerminal();
    const { service, emit, persist, cm, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    cm.getFingerprint.mockReturnValue('SHA256:abc');
    persist.mockImplementation(async () => terminal.emitClose());

    const info = await service.connect('h1');

    expect(info.status).toBe('closed');
    expect(service.listSessions()).toHaveLength(0);
    expect(emit.mock.calls.map(([event]) => event.type)).toEqual(['sessionCreated', 'sessionStatus', 'sessionClosed']);
    expect(service.attach('t1')).toBeNull();
  });

  it('attach liefert die bisherige Ausgabe genau einmal und puffert danach nicht weiter', async () => {
    const terminal = makeTerminal();
    const { service, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    await service.connect('h1');
    terminal.emitData(Buffer.from('Grüße '));
    terminal.emitData(Buffer.from('$ '));

    expect(service.attach('t1')).toBe('Grüße $ ');
    terminal.emitData(Buffer.from('spaeter'));
    expect(service.attach('t1')).toBe('');
  });

  it('der Wiedergabepuffer ist auf 256 KiB begrenzt und verwirft die aeltesten Daten', async () => {
    const terminal = makeTerminal();
    const { service, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    await service.connect('h1');

    terminal.emitData(Buffer.from('a'.repeat(1024)));
    for (let i = 0; i < 256; i++) {
      terminal.emitData(Buffer.from('b'.repeat(1024)));
    }

    // Kein expect(...).toBe auf den Inhalt: ein Diff ueber 256 KiB waere unlesbar.
    expect(service.attach('t1') === 'b'.repeat(256 * 1024)).toBe(true);
  });

  it.each(['disconnect', 'close', 'dispose'] as const)('%s gibt den Wiedergabepuffer frei', async (how) => {
    const terminal = makeTerminal();
    const { service, sm } = makeService();
    sm.open.mockResolvedValue(terminal);
    await service.connect('h1');
    terminal.emitData(Buffer.from('geheim'));

    if (how === 'disconnect') {
      service.disconnect('t1');
    } else if (how === 'close') {
      terminal.emitClose();
    } else {
      await service.dispose();
    }
    // Nachzuegler duerfen keinen neuen Puffer anlegen.
    terminal.emitData(Buffer.from('nachzuegler'));

    expect(service.attach('t1') ?? '').toBe('');
  });

  it('exec fuehrt ein Kommando ueber den CommandRunner aus und liefert das Ergebnis', async () => {
    const { service, getConfig, rr } = makeService();
    rr.run.mockResolvedValue({ success: true, exitCode: 0, output: 'ok\n' });

    const result = await service.exec('h1', 'uptime', 5000);

    expect(getConfig).toHaveBeenCalledWith('h1');
    expect(rr.run).toHaveBeenCalledWith('h1', config, 'uptime', 5000, undefined);
    expect(result).toEqual({ hostId: 'h1', success: true, exitCode: 0, output: 'ok\n' });
  });

  it('exec reicht optionales stdin an den CommandRunner weiter', async () => {
    const { service, rr } = makeService();
    rr.run.mockResolvedValue({ success: true, exitCode: 0, output: 'ok' });

    await service.exec('h1', 'cat', 5000, 'hallo\n');
    expect(rr.run).toHaveBeenCalledWith('h1', expect.anything(), 'cat', 5000, 'hallo\n');
  });
});
