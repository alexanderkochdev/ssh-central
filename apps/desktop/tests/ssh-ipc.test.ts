import { describe, it, expect, vi } from 'vitest';
import { IpcChannels } from '@ssh-central/ipc-contracts';

type IpcHandler = (...args: unknown[]) => unknown;

const handlers = vi.hoisted(() => new Map<string, IpcHandler>());
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: IpcHandler) => void handlers.set(channel, fn) },
}));

import { registerSshIpc } from '../src/main/ipc/ssh.ipc.js';

describe('ssh:attach', () => {
  it('sendet die bisherige Ausgabe synchron als Event an das aufrufende Fenster', () => {
    const attach = vi.fn().mockReturnValueOnce('$ ').mockReturnValueOnce(null);
    registerSshIpc({ ssh: { attach } } as never);
    const sender = { send: vi.fn() };
    const invoke = () => handlers.get(IpcChannels.sshAttach)!({ sender }, { sessionId: 's1' });

    expect(invoke()).toBe(true);
    expect(sender.send).toHaveBeenCalledWith(IpcChannels.sshEvent, {
      type: 'sessionReplay',
      sessionId: 's1',
      data: '$ ',
    });

    expect(invoke()).toBe(false);
    expect(sender.send).toHaveBeenCalledTimes(1);
  });
});

describe('ssh:write', () => {
  it('reicht Fenster-Eingaben ueber den gesteuerten Weg weiter', () => {
    const writeInput = vi.fn();
    registerSshIpc({ ssh: { writeInput } } as never);
    handlers.get(IpcChannels.sshWrite)!({}, { sessionId: 's1', data: 'x' });
    expect(writeInput).toHaveBeenCalledWith('s1', 'x');
  });
});
