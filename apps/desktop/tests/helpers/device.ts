import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { app } from 'electron';
import type { Host } from '@ssh-central/ipc-contracts';
import { HostStore } from '../../src/main/services/host-store.js';
import { VaultService } from '../../src/main/services/vault-service.js';
import { CHEAP_VAULT } from './cheap-kdf.js';

/** Ein "Geraet": eigenes userData mit echtem VaultService (echte .kdbx) und HostStore wie in index.ts. */
export interface Device {
  dir: string;
  vault: VaultService;
  hosts: HostStore;
  log: { warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  path: (name: string) => string;
  /** Wie der IPC-Handler: entsperren, dann hosts.json uebernehmen. */
  unlock: (password?: string) => Promise<void>;
  /** Neustart der App auf demselben userData. */
  restart: () => Promise<Device>;
}

export const PASSWORD = 'pw-1234567890';

const created: string[] = [];

/** Voraussetzung im Test: `vi.mock('electron', () => ({ app: { getPath: vi.fn() } }))`. */
export async function startDevice(existingDir?: string, vaultOptions = CHEAP_VAULT): Promise<Device> {
  const dir = existingDir ?? (await mkdtemp(join(tmpdir(), 'ssh-central-device-')));
  if (!existingDir) {
    created.push(dir);
  }
  vi.mocked(app.getPath).mockReturnValue(dir);
  const vault = new VaultService(vaultOptions);
  const log = { warn: vi.fn(), error: vi.fn() };
  const path = (name: string): string => join(dir, name);
  const hosts = new HostStore({
    legacyPath: path('hosts.json'),
    localStatePath: path('host-local-state.json'),
    activeVault: () => vault.underlying,
    countVaults: async () => (await vault.listVaults()).filter((meta) => meta.exists).length,
    log,
  });
  await hosts.load();
  return {
    dir,
    vault,
    hosts,
    log,
    path,
    unlock: async (password = PASSWORD) => {
      await vault.unlock(password);
      await hosts.importLegacyHosts();
    },
    restart: async () => {
      vault.lock();
      return startDevice(dir, vaultOptions);
    },
  };
}

export async function removeDevices(): Promise<void> {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}

/** Kopiert NUR die Tresor-Datei auf ein anderes Geraet - so wie es ein Nutzer von Hand tut. */
export async function copyVault(from: Device, to: Device, name = 'default'): Promise<void> {
  await mkdir(to.path('vaults'), { recursive: true });
  await copyFile(from.path(`vaults/${name}.kdbx`), to.path(`vaults/${name}.kdbx`));
}

export async function readJson<T = unknown>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

export async function writeLegacy(device: Device, hosts: unknown): Promise<void> {
  await writeFile(device.path('hosts.json'), JSON.stringify(hosts), 'utf8');
}

let counter = 0;

/** Host im Format der alten hosts.json. */
export function legacyHost(overrides: Partial<Host> = {}): Host {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    name: `Host ${counter}`,
    host: `10.0.0.${counter}`,
    port: 22,
    username: 'root',
    authMethod: 'password',
    secrets: {},
    tags: [],
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides,
  };
}
