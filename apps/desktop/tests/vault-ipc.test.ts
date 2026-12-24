import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IpcChannels } from '@ssh-central/ipc-contracts';

type IpcHandler = (...args: unknown[]) => unknown;

const ipcMock = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  clipboard: { readText: vi.fn(() => ''), writeText: vi.fn() },
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => {
      ipcMock.handlers.set(channel, fn);
    },
  },
  clipboard: ipcMock.clipboard,
}));

const logMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn() }));
vi.mock('electron-log', () => ({ default: logMock }));

import { registerVaultIpc } from '../src/main/ipc/vault.ipc.js';

function invoke(channel: string, ...args: unknown[]): unknown {
  const handler = ipcMock.handlers.get(channel);
  if (!handler) {
    throw new Error(`Kein Handler fuer Kanal ${channel}`);
  }
  return handler(...args);
}

function makeServices() {
  const vault = {
    underlying: { isUnlocked: true },
    status: vi.fn(),
    listVaults: vi.fn(),
    switchVault: vi.fn(),
    create: vi.fn(),
    unlock: vi.fn(),
    strengthenKdf: vi.fn().mockResolvedValue('unchanged'),
    lock: vi.fn(),
    changeMasterPassword: vi.fn(),
    listEntries: vi.fn(),
    createEntry: vi.fn(),
    updateEntry: vi.fn(),
    deleteEntry: vi.fn(),
    generateKey: vi.fn(),
    importKey: vi.fn(),
    updateKey: vi.fn(),
    getEntryPrivateKey: vi.fn(),
  };
  return {
    vault,
    hosts: { importLegacyHosts: vi.fn().mockResolvedValue(undefined) },
    ssh: { dispose: vi.fn().mockResolvedValue(undefined) },
    sftp: { dispose: vi.fn().mockResolvedValue(undefined) },
  };
}

describe('registerVaultIpc', () => {
  let services: ReturnType<typeof makeServices>;
  let onLock: ReturnType<typeof vi.fn>;
  let onUnlock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    ipcMock.handlers.clear();
    ipcMock.clipboard.readText.mockReset().mockReturnValue('');
    ipcMock.clipboard.writeText.mockReset();
    logMock.error.mockReset();
    logMock.info.mockReset();
    services = makeServices();
    onLock = vi.fn();
    onUnlock = vi.fn();
    registerVaultIpc(services as never, onLock as () => void, onUnlock as () => void);
  });

  it('vaultUnlock ruft services.vault.unlock und onUnlock bei Erfolg', async () => {
    services.vault.unlock.mockResolvedValue(undefined);
    await invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'pw-1234567890' });
    expect(services.vault.unlock).toHaveBeenCalledWith('pw-1234567890');
    expect(onUnlock).toHaveBeenCalled();
  });

  it('Entsperren und Anlegen antworten erst, wenn die Hosts bereitstehen', async () => {
    for (const [channel, request] of [
      [IpcChannels.vaultUnlock, { masterPassword: 'pw-1234567890' }],
      [IpcChannels.vaultCreate, { name: 'main', masterPassword: 'pw-1234567890' }],
    ] as const) {
      const steps: string[] = [];
      services.hosts.importLegacyHosts.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        steps.push('hosts');
      });
      onUnlock.mockImplementationOnce(() => steps.push('onUnlock'));
      await invoke(channel, {}, request);
      expect(steps).toEqual(['hosts', 'onUnlock']);
    }
  });

  it('verstaerkt den Tresor nach der Host-Uebernahme und vor der Antwort', async () => {
    const steps: string[] = [];
    services.hosts.importLegacyHosts.mockImplementationOnce(async () => void steps.push('hosts'));
    services.vault.strengthenKdf.mockImplementationOnce(async () => {
      steps.push('kdf');
      return 'strengthened';
    });
    onUnlock.mockImplementationOnce(() => steps.push('onUnlock'));
    await invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'pw-1234567890' });
    expect(steps).toEqual(['hosts', 'kdf', 'onUnlock']);
    expect(logMock.info).toHaveBeenCalledTimes(1);
  });

  it('ein gescheitertes Verstaerken wird ohne Passwort protokolliert und verhindert den Unlock nicht', async () => {
    services.vault.strengthenKdf.mockRejectedValueOnce(
      new Error('nicht gespeichert', { cause: Object.assign(new Error('read-only'), { code: 'EROFS' }) }),
    );
    await invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'geheim-1234567' });
    expect(onUnlock).toHaveBeenCalledTimes(1);
    const logged = logMock.error.mock.calls.flat().join(' ');
    expect(logged).toContain('[EROFS] read-only');
    expect(logged).not.toContain('geheim-1234567');
  });

  it('ein Tresor mit fremder KDF bekommt nur einen Hinweis im Protokoll', async () => {
    services.vault.strengthenKdf.mockResolvedValueOnce('foreign');
    await invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'pw-1234567890' });
    expect(logMock.info).toHaveBeenCalledTimes(1);
    expect(logMock.error).not.toHaveBeenCalled();
  });

  it('protokolliert die Ursachenkette, aber nie das Passwort', async () => {
    const cause = new Error('Cannot find native binding', { cause: new Error('ERR_DLOPEN_FAILED: vcruntime140.dll') });
    const failure = new Error('Argon2 konnte nicht geladen werden', { cause });
    services.vault.unlock.mockRejectedValueOnce(failure);
    await expect(invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'geheim-1234567' })).rejects.toBe(failure);
    const logged = logMock.error.mock.calls.flat().join(' ');
    expect(logged).toContain('Cannot find native binding');
    expect(logged).toContain('vcruntime140.dll');
    expect(logged).not.toContain('geheim-1234567');
    await invoke(IpcChannels.vaultLock);
  });

  it('protokolliert ein falsches Passwort nicht', async () => {
    services.vault.unlock.mockRejectedValueOnce(new Error('falsch'));
    await expect(invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'pw-1234567890' })).rejects.toThrow('falsch');
    expect(logMock.error).not.toHaveBeenCalled();
    await invoke(IpcChannels.vaultLock);
  });

  it('sperrt nach 5 Fehlversuchen (Brute-Force-Throttle)', async () => {
    services.vault.unlock.mockRejectedValue(new Error('falsch'));

    for (let i = 0; i < 5; i += 1) {
      await expect(invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'pw-1234567890' })).rejects.toThrow('falsch');
    }
    // Naechster Versuch wird vor dem Argon2-Aufruf abgelehnt.
    await expect(invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'pw-1234567890' })).rejects.toThrow(
      'Zu viele Fehlversuche',
    );
    expect(services.vault.unlock).toHaveBeenCalledTimes(5);
    expect(onUnlock).not.toHaveBeenCalled();
  });

  it('vaultLock kappt Verbindungen, sperrt den Tresor und hebt den Throttle auf', async () => {
    services.vault.unlock.mockRejectedValue(new Error('falsch'));
    for (let i = 0; i < 5; i += 1) {
      await expect(invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'pw' })).rejects.toThrow();
    }
    await expect(invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'pw' })).rejects.toThrow(
      'Zu viele Fehlversuche',
    );

    invoke(IpcChannels.vaultLock);
    expect(services.ssh.dispose).toHaveBeenCalled();
    expect(services.sftp.dispose).toHaveBeenCalled();
    expect(services.vault.lock).toHaveBeenCalled();
    expect(onLock).toHaveBeenCalled();

    // Throttle aufgehoben -> Unlock ruft services wieder auf.
    services.vault.unlock.mockResolvedValue(undefined);
    await expect(invoke(IpcChannels.vaultUnlock, {}, { masterPassword: 'pw-1234567890' })).resolves.toBeUndefined();
    expect(services.vault.unlock).toHaveBeenCalled();
  });

  it('vaultStatus/list/switch delegieren an den Service', async () => {
    services.vault.status.mockResolvedValue({ status: 'locked', exists: true });
    await expect(invoke(IpcChannels.vaultStatus)).resolves.toEqual({ status: 'locked', exists: true });

    services.vault.switchVault.mockResolvedValue({ status: 'no-vault', exists: false });
    await expect(invoke(IpcChannels.vaultSwitch, {}, 'other')).resolves.toEqual({ status: 'no-vault', exists: false });

    services.vault.create.mockResolvedValue(undefined);
    await invoke(IpcChannels.vaultCreate, {}, { name: 'main', masterPassword: 'pw-1234567890' });
    expect(services.vault.create).toHaveBeenCalledWith('main', 'pw-1234567890');
  });

  it('Entry- und Keychain-Handler delegieren an den Service', async () => {
    services.vault.listEntries.mockReturnValue([]);
    expect(invoke(IpcChannels.vaultEntriesList)).toEqual([]);

    services.vault.generateKey.mockResolvedValue({ id: 'k1', keyType: 'ssh-ed25519' });
    await expect(invoke(IpcChannels.vaultKeyGenerate, {}, { keyType: 'ed25519' })).resolves.toEqual({
      id: 'k1',
      keyType: 'ssh-ed25519',
    });
  });

  it('vaultKeyUpdate/vaultKeyCopyPrivate delegieren an den Service', async () => {
    const request = { id: 'k1', title: 'Neu', notes: 'Notiz' };
    services.vault.updateKey.mockResolvedValue({ id: 'k1', title: 'Neu' });
    await expect(invoke(IpcChannels.vaultKeyUpdate, {}, request)).resolves.toEqual({ id: 'k1', title: 'Neu' });
    expect(services.vault.updateKey).toHaveBeenCalledWith(request);

    services.vault.getEntryPrivateKey.mockReturnValue('PRIVATE-KEY');
    expect(invoke(IpcChannels.vaultKeyCopyPrivate, {}, { id: 'k1' })).toBeUndefined();
    expect(services.vault.getEntryPrivateKey).toHaveBeenCalledWith('k1');
    expect(ipcMock.clipboard.writeText).toHaveBeenCalledWith('PRIVATE-KEY');
  });

  it('vaultKeyCopyPrivate verweigert Kopieren bei gesperrtem Tresor', () => {
    services.vault.underlying.isUnlocked = false;
    expect(() => invoke(IpcChannels.vaultKeyCopyPrivate, {}, { id: 'k1' })).toThrow(/entsperrt/);
    expect(services.vault.getEntryPrivateKey).not.toHaveBeenCalled();
    expect(ipcMock.clipboard.writeText).not.toHaveBeenCalled();
  });

  it('vaultKeyCopyPrivate reicht die ID an den Service (Validierung dort)', () => {
    services.vault.getEntryPrivateKey.mockImplementation((id: unknown) => {
      if (typeof id !== 'string' || id.length === 0) {
        throw new Error('Ungueltige Eintrags-ID.');
      }
      return 'PRIVATE-KEY';
    });
    expect(() => invoke(IpcChannels.vaultKeyCopyPrivate, {}, { id: 42 })).toThrow(/Eintrags-ID/);
    expect(() => invoke(IpcChannels.vaultKeyCopyPrivate, {}, null)).toThrow(/Eintrags-ID/);
    expect(services.vault.getEntryPrivateKey).toHaveBeenCalledWith(42);
  });

  it('vaultLock entfernt einen bewachten privaten Key aus der Zwischenablage', () => {
    services.vault.getEntryPrivateKey.mockReturnValue('PRIVATE-KEY');
    invoke(IpcChannels.vaultKeyCopyPrivate, {}, { id: 'k1' });
    expect(ipcMock.clipboard.writeText).toHaveBeenLastCalledWith('PRIVATE-KEY');

    ipcMock.clipboard.readText.mockReturnValue('PRIVATE-KEY');
    invoke(IpcChannels.vaultLock);
    expect(ipcMock.clipboard.writeText).toHaveBeenLastCalledWith('');
  });
});
