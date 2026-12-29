import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { USER_SETTINGS_DEFAULTS, VAULT_SETTINGS_DEFAULTS } from '@ssh-central/ipc-contracts';
import { PluginManager, type PluginServices } from '../../src/main/plugin/plugin-manager.js';

export function makePluginManager(pluginsDir: string, overrides: Partial<PluginServices> = {}): PluginManager {
  const base: PluginServices = {
    hosts: () => [],
    getUserSettings: () => ({ ...USER_SETTINGS_DEFAULTS }),
    getVaultSettings: () => ({ ...VAULT_SETTINGS_DEFAULTS }),
    openTerminal: async () => ({ sessionId: 's' }),
    writeTerminal: async () => {},
    resizeTerminal: async () => {},
    closeTerminal: async () => {},
    onTerminalData: () => () => {},
    onTerminalClose: () => () => {},
    setTerminalInput: () => {},
    takeTerminalInputFlag: () => false,
    showInTerminal: () => {},
    clearTerminalReplay: () => {},
    listSessions: () => [],
    exec: async (hostId) => ({ hostId, success: true, exitCode: 0, output: '' }),
    sftpTransfer: async () => ({ id: 't' }),
    sftpCancel: async () => {},
    sftpList: async () => [],
    sftpStat: async (_hostId, path) => ({ name: path, path, isDirectory: false }),
    sftpMkdir: async () => {},
    sftpRename: async () => {},
    sftpRemove: async () => {},
    sftpReadFile: async () => '',
    sftpWriteFile: async () => {},
    openWindow: async () => ({ id: 'w' }),
    closeWindow: async () => {},
    attachTerminalWindow: async () => ({ id: 'attached' }),
    openTerminalWindow: async () => ({ id: 'tw', sessionId: 's' }),
    openSftpWindow: async () => ({ id: 'sw' }),
    dialog: async () => null,
    emitToUi: () => {},
  };
  return new PluginManager(pluginsDir, { ...base, ...overrides });
}

export interface PluginFixture {
  name?: string;
  version?: string;
  permissions?: string[];
  manifest?: Record<string, unknown>;
  /** Rumpf von `register(api)`. */
  register?: string;
  /** Kompletter Inhalt von index.js; `null` laesst die Datei weg. */
  code?: string | null;
  files?: Record<string, string>;
}

/** Dateien eines Plugins; `probe` liefert standardmaessig die Version des laufenden Codes. */
export function pluginFiles(fixture: PluginFixture = {}): Record<string, string> {
  const { name = 'demo', version = '1.0.0', permissions = [], manifest = {} } = fixture;
  const sshCentral = {
    permissions: Object.fromEntries(permissions.map((permission) => [permission, true])),
    ...(manifest.sshCentral as Record<string, unknown> | undefined),
  };
  const register = fixture.register ?? '';
  const code =
    fixture.code === undefined
      ? `module.exports = { register(api) { api.ipc.handle('probe', async () => '${version}'); ${register} } };`
      : fixture.code;
  return {
    'package.json': JSON.stringify({ name, version, main: 'index.js', ...manifest, sshCentral }),
    ...(code === null ? {} : { 'index.js': code }),
    ...fixture.files,
  };
}

export function zipBuffer(files: Record<string, string | Buffer>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.from(content));
  }
  return zip.toBuffer();
}

export async function writePluginZip(dir: string, fixture: PluginFixture): Promise<string> {
  const zipPath = join(dir, `plugin-${Math.random().toString(36).slice(2)}.zip`);
  await writeFile(zipPath, zipBuffer(pluginFiles(fixture)));
  return zipPath;
}

/** Installiert ein Plugin direkt auf der Platte (ohne ZIP) und gibt es optional frei. */
export async function seedPlugin(pluginsDir: string, fixture: PluginFixture, approved = true): Promise<void> {
  const name = fixture.name ?? 'demo';
  for (const [file, content] of Object.entries(pluginFiles(fixture))) {
    const path = join(pluginsDir, name, file);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, content, 'utf8');
  }
  if (approved) {
    await writeFile(
      join(pluginsDir, 'consent.json'),
      JSON.stringify({ [name]: { requested: fixture.permissions ?? [] } }),
      'utf8',
    );
  }
}

/** Version des laufenden Plugin-Codes oder `null`, wenn kein Code laeuft. */
export async function runningVersion(manager: PluginManager, name = 'demo'): Promise<unknown> {
  const response = await manager.invokeIpc({ plugin: name, channel: 'probe', payload: null });
  return response.ok ? response.value : null;
}
