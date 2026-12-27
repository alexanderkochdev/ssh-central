import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IpcChannels } from '@ssh-central/ipc-contracts';
import type { Host, HostUpsertRequest } from '@ssh-central/ipc-contracts';

type IpcHandler = (...args: unknown[]) => unknown;

const ipcMock = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>() }));

vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => {
      ipcMock.handlers.set(channel, fn);
    },
  },
}));

import { registerHostsIpc } from '../src/main/ipc/hosts.ipc.js';
import { PASSWORD, legacyHost, removeDevices, startDevice, writeLegacy, type Device } from './helpers/device.js';

let device: Device;

beforeEach(async () => {
  ipcMock.handlers.clear();
  device = await startDevice();
  await device.vault.create('default', PASSWORD);
  registerHostsIpc({
    vault: device.vault,
    hosts: device.hosts,
    ssh: { invalidateHost: vi.fn() },
    sftp: { invalidateHost: vi.fn() },
  } as never);
});
afterEach(removeDevices);

async function upsert(name: string, secrets: HostUpsertRequest['secrets'], id?: string): Promise<Host> {
  const request: HostUpsertRequest = {
    host: { id, name, host: '1.2.3.4', port: 22, username: 'root', authMethod: 'password', tags: [] },
    secrets,
  };
  return (await ipcMock.handlers.get(IpcChannels.hostsUpsert)!({}, request)) as Host;
}

function entry(id: string | undefined) {
  const vault = device.vault.underlying;
  return {
    title: vault.getSecret(id!, 'title'),
    userName: vault.getSecret(id!, 'userName'),
    password: vault.getSecret(id!, 'password'),
  };
}

describe('hostsUpsert mit neuem Passwort', () => {
  it('geteilter Eintrag: legt einen neuen an, der andere Host behaelt seinen', async () => {
    const a = await upsert('A', { userName: 'anna', password: 'alt' });
    const passwordRef = a.secrets.passwordRef;
    const b = await upsert('B', { passwordRef });

    const saved = await upsert('B', { userName: 'bert', password: 'neu' }, b.id);

    expect(entry(passwordRef)).toEqual({ title: 'A · Passwort', userName: 'anna', password: 'alt' });
    expect(device.hosts.getById(a.id)?.secrets.passwordRef).toBe(passwordRef);
    expect(saved.secrets.passwordRef).not.toBe(passwordRef);
    expect(entry(saved.secrets.passwordRef)).toEqual({ title: 'B · Passwort', userName: 'bert', password: 'neu' });
  });

  it('neuer Host mit Referenz und Passwort: der bereits genutzte Eintrag bleibt unveraendert', async () => {
    const a = await upsert('A', { userName: 'anna', password: 'alt' });
    const passwordRef = a.secrets.passwordRef;

    const b = await upsert('B', { passwordRef, userName: 'bert', password: 'neu' });

    expect(entry(passwordRef)).toEqual({ title: 'A · Passwort', userName: 'anna', password: 'alt' });
    expect(entry(b.secrets.passwordRef).password).toBe('neu');
  });

  it('geteilt mit einem Host, der nur in hosts.json steht: dessen Eintrag bleibt unveraendert', async () => {
    const b = await upsert('B', { userName: 'anna', password: 'alt' });
    const passwordRef = b.secrets.passwordRef;
    await writeLegacy(device, [legacyHost({ secrets: { passwordRef } })]);
    await device.hosts.load();

    const saved = await upsert('B', { userName: 'bert', password: 'neu' }, b.id);

    expect(entry(passwordRef).password).toBe('alt');
    expect(entry(saved.secrets.passwordRef).password).toBe('neu');
  });

  it('geloeschter Eintrag: legt einen neuen an', async () => {
    const host = await upsert('A', { userName: 'anna', password: 'alt' });
    await device.vault.underlying.deleteEntry(host.secrets.passwordRef!);

    const saved = await upsert('A', { userName: 'anna', password: 'neu' }, host.id);

    expect(saved.secrets.passwordRef).not.toBe(host.secrets.passwordRef);
    expect(entry(saved.secrets.passwordRef).password).toBe('neu');
  });

  it('allein genutzter Eintrag: wird aktualisiert, keine Dublette', async () => {
    const host = await upsert('A', { userName: 'anna', password: 'alt' });

    const saved = await upsert('A2', { userName: 'bert', password: 'neu' }, host.id);

    expect(saved.secrets.passwordRef).toBe(host.secrets.passwordRef);
    expect(entry(saved.secrets.passwordRef)).toEqual({ title: 'A2 · Passwort', userName: 'bert', password: 'neu' });
    expect(device.vault.underlying.listEntries()).toHaveLength(1);
  });
});
