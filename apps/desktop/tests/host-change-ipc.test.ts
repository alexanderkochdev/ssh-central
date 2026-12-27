import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IpcChannels, type Host, type HostUpsertRequest } from '@ssh-central/ipc-contracts';

type IpcHandler = (event: unknown, request: unknown) => unknown;

const handlers = vi.hoisted(() => new Map<string, IpcHandler>());
vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
  ipcMain: { handle: (channel: string, handler: IpcHandler) => handlers.set(channel, handler) },
}));

import { registerHostsIpc } from '../src/main/ipc/hosts.ipc.js';
import { PASSWORD, removeDevices, startDevice, type Device } from './helpers/device.js';

const FINGERPRINT = 'SHA256:alt';

/** Geaenderter Host, waehrend noch eine Verbindung offen ist: echter Tresor, echter HostStore. */
describe('hosts:upsert bei bestehender Verbindung', () => {
  const ssh = { invalidateHost: vi.fn() };
  const sftp = { invalidateHost: vi.fn() };
  let device: Device;
  let host: Host;

  beforeEach(async () => {
    device = await startDevice();
    await device.vault.create('default', PASSWORD);
    registerHostsIpc({ vault: device.vault, hosts: device.hosts, ssh, sftp } as never);
    host = await upsert({}, { secrets: { userName: 'root', password: 'alt' } });
    await device.hosts.setFingerprint(host.id, FINGERPRINT);
    vi.clearAllMocks();
  });
  afterEach(async () => {
    host = undefined as never;
    await removeDevices();
  });

  function upsert(
    changes: Partial<HostUpsertRequest['host']>,
    request: Omit<HostUpsertRequest, 'host'> = {},
  ): Promise<Host> {
    const base = { name: 'Web', host: '1.2.3.4', port: 22, username: 'root', authMethod: 'password' } as const;
    const payload: HostUpsertRequest = { host: { ...base, tags: [], id: host?.id, ...changes }, ...request };
    return handlers.get(IpcChannels.hostsUpsert)!({}, payload) as Promise<Host>;
  }

  function expectInvalidated(): void {
    expect(ssh.invalidateHost).toHaveBeenCalledExactlyOnceWith(host.id);
    expect(sftp.invalidateHost).toHaveBeenCalledExactlyOnceWith(host.id);
  }

  it.each([{ host: '5.6.7.8' }, { port: 2222 }])('%o: Verbindung und Fingerprint verworfen', async (changes) => {
    // Auch ein mitgeschickter alter Fingerprint darf ihn nicht wiederherstellen.
    const saved = await upsert({ ...changes, fingerprint: FINGERPRINT });
    expectInvalidated();
    expect(saved.fingerprint).toBeUndefined();
    expect(device.hosts.getById(host.id)?.fingerprint).toBeUndefined();
  });

  it('anderer Benutzer: Verbindung verworfen, Fingerprint bleibt', async () => {
    await upsert({ username: 'deploy' });
    expectInvalidated();
    expect(device.hosts.getById(host.id)?.fingerprint).toBe(FINGERPRINT);
  });

  it('neues Passwort im selben Tresor-Eintrag: Verbindung verworfen, Fingerprint bleibt', async () => {
    const saved = await upsert({}, { secrets: { userName: 'root', password: 'neu' } });
    expect(saved.secrets).toEqual(host.secrets);
    expectInvalidated();
    expect(saved.fingerprint).toBe(FINGERPRINT);
  });

  it('Host-Key zuruecksetzen: Verbindung und Fingerprint verworfen, der naechste Key wird gemerkt', async () => {
    const saved = await upsert({ fingerprint: FINGERPRINT }, { resetHostKey: true });
    expectInvalidated();
    expect(saved.fingerprint).toBeUndefined();
    expect(saved).not.toHaveProperty('resetHostKey');
    await device.hosts.setFingerprint(host.id, 'SHA256:neu');
    expect(device.hosts.getById(host.id)?.fingerprint).toBe('SHA256:neu');
  });

  it('Name, Tags, Notizen, Lesezeichen: Verbindung und Fingerprint bleiben', async () => {
    const saved = await upsert(
      {
        name: 'Neu',
        tags: ['prod'],
        notes: 'Notiz',
        sftpBookmarks: [{ slug: 'w', label: 'Web', description: '', path: '/var/www' }],
      },
      { secrets: { passwordRef: host.secrets.passwordRef } },
    );
    expect(ssh.invalidateHost).not.toHaveBeenCalled();
    expect(sftp.invalidateHost).not.toHaveBeenCalled();
    expect(saved).toMatchObject({ name: 'Neu', fingerprint: FINGERPRINT });
  });
});
