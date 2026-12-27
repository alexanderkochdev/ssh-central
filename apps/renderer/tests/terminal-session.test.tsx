// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import type { SshEvent, SshReplayEvent } from '@ssh-central/ipc-contracts';

const { written } = vi.hoisted(() => ({ written: [] as string[] }));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options = {};
    rows = 24;
    loadAddon = vi.fn();
    open = vi.fn();
    refresh = vi.fn();
    onData = vi.fn();
    onResize = vi.fn();
    // Nach dispose() sieht der User nichts mehr: verworfene Terminals (StrictMode) zaehlen nicht.
    dispose = () => void (written.length = 0);
    write = (data: string) => void written.push(data);
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = vi.fn();
  },
}));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));

import { TerminalSession } from '../src/features/terminal/TerminalSession.js';

const handlers = new Set<(payload: unknown) => void>();
const attach = vi.fn();
let reply!: { resolve(attached: boolean): void; reject(err: Error): void };

function send(event: SshEvent | SshReplayEvent): void {
  handlers.forEach((handler) => handler(event));
}
const data = (text: string, sessionId = 's1'): SshEvent => ({ type: 'sessionData', sessionId, data: text });
const replay = (text: string): SshReplayEvent => ({ type: 'sessionReplay', sessionId: 's1', data: text });

beforeEach(() => {
  written.length = 0;
  attach.mockReset().mockImplementation(() => new Promise<boolean>((resolve, reject) => (reply = { resolve, reject })));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  Object.assign(window, {
    api: {
      ssh: { attach },
      onEvent: (_channel: string, handler: (payload: unknown) => void) => {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

async function mount(strict = false): Promise<void> {
  const session = <TerminalSession sessionId="s1" fontSize={14} />;
  await act(async () => void render(strict ? <StrictMode>{session}</StrictMode> : session));
}

describe('TerminalSession: Anfangsausgabe', () => {
  it('schreibt jede Ausgabe genau einmal, auch wenn die Antwort vor der Wiedergabe eintrifft', async () => {
    await mount();
    expect(attach).toHaveBeenCalledWith({ sessionId: 's1' });

    send(data('Willkommen ')); // steckt bereits in der Wiedergabe
    await act(async () => reply.resolve(true));
    send(replay('Willkommen $ '));
    send(data('ls'));
    send(data('fremd', 's2'));

    expect(written).toEqual(['Willkommen $ ', 'ls']);
  });

  it('StrictMode: der zweite Mount bekommt die Anfangsausgabe', async () => {
    await mount(true);
    expect(attach).toHaveBeenCalledTimes(1);

    send(replay('$ '));
    expect(written).toEqual(['$ ']);
  });

  it('meldet eine bereits beendete Session genau einmal', async () => {
    await mount();
    await act(async () => reply.resolve(false));
    send({ type: 'sessionStatus', sessionId: 's1', status: 'closed' });

    expect(written).toHaveLength(1);
    expect(written[0]).toContain('Session geschlossen');
  });

  it('zeigt neue Ausgaben, wenn attach fehlschlaegt', async () => {
    await mount();
    await act(async () => reply.reject(new Error('kaputt')));
    send(data('weiter'));

    expect(written).toEqual(['weiter']);
  });
});
