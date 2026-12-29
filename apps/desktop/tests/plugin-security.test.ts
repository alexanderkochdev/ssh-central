import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AdmZip from 'adm-zip';
import { PluginManager, type PluginServices } from '../src/main/plugin/plugin-manager.js';
import { isValidPluginId, resolvePluginDir, resolvePluginEntry } from '../src/main/plugin/plugin-id.js';
import { USER_SETTINGS_DEFAULTS, VAULT_SETTINGS_DEFAULTS, type Host } from '@ssh-central/ipc-contracts';

/**
 * Sicherheits-Regressionstests fuer Plugin-Installation, Pfad-Containment und das
 * Berechtigungs-/Freigabe-Modell. Alle Dateien liegen in temporaeren Verzeichnissen.
 */

let root: string;
let pluginsDir: string;
let outsideDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'plugin-security-'));
  pluginsDir = join(root, 'plugins');
  outsideDir = join(root, 'outside');
  await mkdir(pluginsDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeHost(): Host {
  return {
    id: 'h1',
    name: 'Web',
    host: '1.2.3.4',
    port: 22,
    username: 'root',
    authMethod: 'password',
    secrets: {},
    tags: [],
    createdAt: 0,
    updatedAt: 0,
  };
}

function makeManager(overrides: Partial<PluginServices> = {}): PluginManager {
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

/** Legt ein Plugin-Verzeichnis direkt im Plugin-Ordner an (ohne ZIP). */
async function writePlugin(name: string, manifest: Record<string, unknown> = {}, registerBody = ''): Promise<void> {
  const dir = join(pluginsDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'index.js', ...manifest }),
    'utf8',
  );
  await writeFile(join(dir, 'index.js'), `module.exports = { register: function (api) { ${registerBody} } };`);
}

async function writeZip(files: Record<string, string>): Promise<string> {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.from(content));
  }
  const zipPath = join(root, `plugin-${Math.random().toString(36).slice(2)}.zip`);
  zip.writeZip(zipPath);
  return zipPath;
}

function manifestFor(name: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ name, version: '1.0.0', main: 'index.js', ...extra });
}

describe('Plugin-ID-Format', () => {
  it('akzeptiert die bisher verwendeten Namen', () => {
    for (const id of ['my-plugin', 'sample_plugin', 'p1', 'a1b2c3']) {
      expect(isValidPluginId(id), id).toBe(true);
    }
  });

  it('lehnt Traversal, absolute Pfade, UNC und reservierte Namen ab', () => {
    const invalid = [
      '',
      '.',
      '..',
      '../outside',
      '..\\outside',
      'a/../../b',
      'a\\b',
      '/abs/path',
      'C:\\Windows',
      'C:relative',
      '\\\\server\\share',
      '//server/share',
      '.secrets',
      'permissions.json',
      'consent.json',
      'options.json',
      'UPPER',
      'with space',
      'with.dot',
      'a'.repeat(65),
      '-leading',
      'trailing-',
    ];
    for (const id of invalid) {
      expect(isValidPluginId(id), JSON.stringify(id)).toBe(false);
    }
    expect(isValidPluginId(undefined)).toBe(false);
    expect(isValidPluginId(42)).toBe(false);
  });

  it('resolvePluginDir bleibt innerhalb von pluginsDir', () => {
    const dir = resolvePluginDir(pluginsDir, 'my-plugin');
    expect(dir.startsWith(resolve(pluginsDir))).toBe(true);
    expect(dir).not.toBe(resolve(pluginsDir));
    expect(() => resolvePluginDir(pluginsDir, '..')).toThrow();
    expect(() => resolvePluginDir(pluginsDir, '../outside')).toThrow();
  });

  it('resolvePluginEntry verbietet absolute Pfade und Ausbrueche', () => {
    const pluginRoot = join(pluginsDir, 'p1');
    expect(resolvePluginEntry(pluginRoot, 'index.js', 'main')).toBe(join(pluginRoot, 'index.js'));
    expect(resolvePluginEntry(pluginRoot, 'dist/index.cjs', 'main')).toBe(join(pluginRoot, 'dist', 'index.cjs'));
    for (const bad of [
      '../evil.js',
      '../../evil.js',
      '/etc/passwd',
      'C:\\evil.js',
      'C:evil.js',
      '\\\\srv\\x',
      '',
      42,
    ]) {
      expect(() => resolvePluginEntry(pluginRoot, bad, 'main'), String(bad)).toThrow();
    }
  });
});

describe('installFromZip: Pfad-Haertung', () => {
  it('installiert ein gueltiges Plugin', async () => {
    const zipPath = await writeZip({
      'package.json': manifestFor('zipped'),
      'index.js': 'module.exports={register(){}};',
    });
    const mgr = makeManager();
    await mgr.installFromZip(zipPath);
    expect(existsSync(join(pluginsDir, 'zipped', 'package.json'))).toBe(true);
  });

  it.each([
    ['../outside', 'Traversal (POSIX)'],
    ['..\\outside', 'Traversal (Windows)'],
    ['..', 'Elternverzeichnis'],
    ['.', 'Plugin-Wurzel selbst'],
    ['/tmp/evil', 'absoluter POSIX-Pfad'],
    ['C:\\Windows\\evil', 'absoluter Windows-Pfad'],
    ['\\\\server\\share\\evil', 'UNC-Pfad'],
    ['.secrets', 'internes Verwaltungsverzeichnis'],
    ['permissions.json', 'Verwaltungsdatei'],
  ])('lehnt Manifest-Namen %s ab (%s)', async (name) => {
    const zipPath = await writeZip({ 'package.json': manifestFor(name), 'index.js': 'module.exports={register(){}};' });
    const mgr = makeManager();
    await expect(mgr.installFromZip(zipPath)).rejects.toThrow();

    // Nichts ausserhalb und nichts im Plugin-Wurzelverzeichnis angelegt/beschaedigt.
    expect(existsSync(join(root, 'outside'))).toBe(true);
    expect(existsSync(join(pluginsDir, 'outside'))).toBe(false);
    expect(existsSync(join(pluginsDir, 'package.json'))).toBe(false);
    expect(existsSync(join(pluginsDir, '.secrets', 'evil.json'))).toBe(false);
    expect(existsSync(join(pluginsDir, 'permissions.json'))).toBe(false);
  });

  it('loescht bei ungueltigem Manifest keine bestehende Installation', async () => {
    await writePlugin('keepme', {}, `api.tabs.register({ id: 't', label: 'T' }, async () => ({ title: 'X' }));`);
    await writeFile(join(pluginsDir, 'consent.json'), JSON.stringify({ keepme: { requested: [] } }), 'utf8');
    const before = await readFile(join(pluginsDir, 'keepme', 'index.js'), 'utf8');

    // Manifest ohne version -> Installation muss abbrechen.
    const zipPath = await writeZip({ 'package.json': JSON.stringify({ name: 'keepme' }) });
    const mgr = makeManager();
    await expect(mgr.installFromZip(zipPath)).rejects.toThrow();

    expect(await readFile(join(pluginsDir, 'keepme', 'index.js'), 'utf8')).toBe(before);
    expect(existsSync(join(pluginsDir, 'keepme', 'package.json'))).toBe(true);
  });

  it('ersetzt eine bestehende Installation erst nach erfolgreicher Validierung', async () => {
    await writePlugin('update-me', {}, '');
    const zipPath = await writeZip({
      'package.json': manifestFor('update-me', { version: '2.0.0' }),
      'index.js': 'module.exports={register(){}};',
    });
    const mgr = makeManager();
    await mgr.installFromZip(zipPath);

    const manifest = JSON.parse(await readFile(join(pluginsDir, 'update-me', 'package.json'), 'utf8'));
    expect(manifest.version).toBe('2.0.0');
  });

  it('lehnt main-Pfade ab, die das Plugin-Verzeichnis verlassen', async () => {
    const zipPath = await writeZip({
      'package.json': manifestFor('mainescape', { main: '../evil.js' }),
      'index.js': 'module.exports={register(){}};',
    });
    const mgr = makeManager();
    await expect(mgr.installFromZip(zipPath)).rejects.toThrow(/main/);
    expect(existsSync(join(pluginsDir, 'mainescape'))).toBe(false);
  });

  it('lehnt ui.entry-Pfade ab, die das Plugin-Verzeichnis verlassen', async () => {
    const zipPath = await writeZip({
      'package.json': manifestFor('uiescape', { sshCentral: { ui: { entry: '../../evil.html' } } }),
      'index.html': '<html></html>',
    });
    const mgr = makeManager();
    await expect(mgr.installFromZip(zipPath)).rejects.toThrow(/ui\.entry/);
    expect(existsSync(join(pluginsDir, 'uiescape'))).toBe(false);
  });
});

describe('Verwaltungs-Operationen: Pfad-Containment', () => {
  it('uninstall entfernt nichts ausserhalb des Plugin-Ordners', async () => {
    await writeFile(join(outsideDir, 'wichtig.txt'), 'bitte nicht loeschen', 'utf8');
    const mgr = makeManager();

    for (const name of ['../outside', '..', '.', '..\\outside', '/tmp/x', '.secrets']) {
      await expect(mgr.uninstall(name), name).rejects.toThrow();
    }
    expect(existsSync(join(outsideDir, 'wichtig.txt'))).toBe(true);
    expect(existsSync(pluginsDir)).toBe(true);
  });

  it('clearPluginData und storageDir validieren die ID', async () => {
    const mgr = makeManager();
    await expect(mgr.clearPluginData('../../etc')).rejects.toThrow();
    expect(() => mgr.storageDir('..')).toThrow();
  });

  it('Secrets/Storage-Pfade entstehen nie aus ungueltigen IDs', async () => {
    const mgr = makeManager();
    await expect(mgr.secretSet('../evil', 'k', 'v')).rejects.toThrow();
    await expect(mgr.storageSet('../evil', 'k', 'v')).rejects.toThrow();
    expect(existsSync(join(root, 'evil.json'))).toBe(false);
    expect(existsSync(join(root, '.secrets'))).toBe(false);
  });

  it('setEnabled validiert die ID', async () => {
    const mgr = makeManager();
    await expect(mgr.setEnabled('../outside', false)).rejects.toThrow();
  });
});

describe('Berechtigungen: Manifest ist keine Zustimmung', () => {
  it('Manifest-Deklarationen erteilen ohne Zustimmung keine Rechte', async () => {
    await writePlugin('declared', { sshCentral: { permissions: { terminal: true, sftp: true } } });
    const mgr = makeManager();
    await mgr.loadAll();

    const info = mgr.list()[0]!;
    expect(info.requestedPermissions).toEqual(['terminal', 'sftp']);
    expect(info.permissions).toEqual([]);
    expect(info.approved).toBe(false);
  });

  it('unbekannte Berechtigungen werden abgewiesen', async () => {
    await writePlugin('unknownperm');
    const mgr = makeManager();
    await mgr.loadAll();
    await expect(mgr.grantPermission('unknownperm', 'root' as unknown as 'terminal')).rejects.toThrow(
      /Unbekannte Berechtigung/,
    );
    expect(mgr.permissionsFor('unknownperm')).toEqual([]);
  });

  it('korrupte permissions.json wird auf bekannte Werte bereinigt', async () => {
    await writePlugin('cleanup');
    await writeFile(
      join(pluginsDir, 'permissions.json'),
      JSON.stringify({ cleanup: ['terminal', 'root', 42], '../evil': ['sftp'] }),
      'utf8',
    );
    const mgr = makeManager();
    await mgr.loadAll();
    expect(mgr.permissionsFor('cleanup')).toEqual(['terminal']);
    expect(mgr.permissionsFor('../evil')).toEqual([]);
  });

  it('erteilt nur eine Berechtigung pro Zustimmungs-Dialog (auch bei parallelen Aufrufen)', async () => {
    let dialogs = 0;
    await writePlugin(
      'parallel',
      {},
      `api.ipc.handle('go', async () => { await api.terminal.open('h1'); return 'ok'; });`,
    );
    await writeFile(join(pluginsDir, 'consent.json'), JSON.stringify({ parallel: { requested: [] } }), 'utf8');
    const mgr = makeManager({
      dialog: async () => {
        dialogs += 1;
        await new Promise((r) => setTimeout(r, 10));
        return true;
      },
    });
    await mgr.loadAll();

    const results = await Promise.all([
      mgr.invokeIpc({ plugin: 'parallel', channel: 'go', payload: {} }),
      mgr.invokeIpc({ plugin: 'parallel', channel: 'go', payload: {} }),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(dialogs).toBe(1);
    expect(mgr.permissionsFor('parallel')).toEqual(['terminal']);
  });

  it('Widerruf sperrt nachfolgende SDK-Aufrufe', async () => {
    await writePlugin(
      'revoke',
      {},
      `api.ipc.handle('go', async () => { await api.terminal.open('h1'); return 'ok'; });`,
    );
    await writeFile(join(pluginsDir, 'consent.json'), JSON.stringify({ revoke: { requested: [] } }), 'utf8');
    const mgr = makeManager({ dialog: async () => false });
    await mgr.loadAll();

    await mgr.grantPermission('revoke', 'terminal');
    expect((await mgr.invokeIpc({ plugin: 'revoke', channel: 'go', payload: {} })).ok).toBe(true);

    await mgr.revokePermission('revoke', 'terminal');
    const denied = await mgr.invokeIpc({ plugin: 'revoke', channel: 'go', payload: {} });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Berechtigung');
  });
});

describe('Option: Berechtigungen automatisch erlauben', () => {
  it('gilt nur fuer das aktivierte Plugin und ueberspringt dessen Dialog', async () => {
    let dialogs = 0;
    for (const name of ['auto', 'manual']) {
      await writePlugin(name, {}, `api.ipc.handle('go', async () => api.terminal.open('h1'));`);
    }
    await writeFile(
      join(pluginsDir, 'consent.json'),
      JSON.stringify({ auto: { requested: [] }, manual: { requested: [] } }),
      'utf8',
    );
    const mgr = makeManager({
      dialog: async () => {
        dialogs += 1;
        return true;
      },
    });
    await mgr.loadAll();
    await mgr.setOptions('auto', { autoApprovePermissions: true });

    expect((await mgr.invokeIpc({ plugin: 'auto', channel: 'go', payload: {} })).ok).toBe(true);
    expect((await mgr.invokeIpc({ plugin: 'manual', channel: 'go', payload: {} })).ok).toBe(true);
    expect(dialogs).toBe(1);
    expect(mgr.list().find((p) => p.name === 'auto')!.options).toEqual({ autoApprovePermissions: true });
  });

  it('bleibt nach Neustart erhalten; korrupte Daten fallen auf Default zurueck', async () => {
    await writePlugin('persist');
    await makeManager().setOptions('persist', { autoApprovePermissions: true });

    const restarted = makeManager();
    await restarted.loadAll();
    expect(restarted.list()[0]!.options).toEqual({ autoApprovePermissions: true });

    await writeFile(
      join(pluginsDir, 'options.json'),
      JSON.stringify({ persist: { autoApprovePermissions: 'ja' }, '../evil': { autoApprovePermissions: true } }),
      'utf8',
    );
    const corrupt = makeManager();
    await corrupt.loadAll();
    expect(corrupt.list()[0]!.options).toEqual({ autoApprovePermissions: false });
  });
});

describe('Freigabe (Zustimmung) des Plugin-Codes', () => {
  it('fuehrt Plugin-Code ohne Freigabe nicht aus', async () => {
    await writePlugin('unapproved', {}, `globalThis.__approvalProbe = 'ran';`);
    const mgr = makeManager();
    await mgr.loadAll();

    expect((globalThis as { __approvalProbe?: string }).__approvalProbe).toBeUndefined();
    expect(mgr.list()[0]!.approved).toBe(false);
  });

  it('fuehrt den Code nach approve() aus', async () => {
    await writePlugin('approved', {}, `globalThis.__approvalProbe2 = 'ran';`);
    const mgr = makeManager();
    await mgr.loadAll();
    await mgr.approve('approved');
    await mgr.loadAll();

    expect((globalThis as { __approvalProbe2?: string }).__approvalProbe2).toBe('ran');
    expect(mgr.list()[0]!.approved).toBe(true);
    delete (globalThis as { __approvalProbe2?: string }).__approvalProbe2;
  });

  it('Ablehnung bleibt nach Neustart wirksam', async () => {
    await writePlugin('denied', {}, `globalThis.__approvalProbe3 = 'ran';`);
    const mgr = makeManager();
    await mgr.loadAll();
    await mgr.approve('denied');
    await mgr.deny('denied');

    const restarted = makeManager();
    await restarted.loadAll();
    expect(restarted.list()[0]!.approved).toBe(false);
    expect((globalThis as { __approvalProbe3?: string }).__approvalProbe3).toBeUndefined();
  });

  it('Update mit zusaetzlichen Berechtigungen verlangt erneute Zustimmung', async () => {
    await writePlugin(
      'upgrade',
      { sshCentral: { permissions: { terminal: true } } },
      `globalThis.__probe4 = (globalThis.__probe4 ?? 0) + 1;`,
    );
    const mgr = makeManager();
    await mgr.loadAll();
    await mgr.approve('upgrade');
    await mgr.loadAll();
    expect(mgr.list()[0]!.approved).toBe(true);

    // Update: zusaetzliche Berechtigung im Manifest.
    await writeFile(
      join(pluginsDir, 'upgrade', 'package.json'),
      JSON.stringify({
        name: 'upgrade',
        version: '1.1.0',
        main: 'index.js',
        sshCentral: { permissions: { terminal: true, sftp: true } },
      }),
      'utf8',
    );
    (globalThis as { __probe4?: number }).__probe4 = 0;
    await mgr.loadAll();

    expect(mgr.list()[0]!.approved).toBe(false);
    expect(mgr.list()[0]!.requestedPermissions).toEqual(['terminal', 'sftp']);
    expect((globalThis as { __probe4?: number }).__probe4).toBe(0);
    delete (globalThis as { __probe4?: number }).__probe4;
  });

  it('migriert bestehende Berechtigungsdaten zu einer Freigabe', async () => {
    await writePlugin('legacy', {}, `globalThis.__probe5 = 'ran';`);
    await writeFile(join(pluginsDir, 'permissions.json'), JSON.stringify({ legacy: ['terminal'] }), 'utf8');

    const mgr = makeManager();
    await mgr.loadAll();

    expect(mgr.list()[0]!.approved).toBe(true);
    expect((globalThis as { __probe5?: string }).__probe5).toBe('ran');
    delete (globalThis as { __probe5?: string }).__probe5;

    // Die Migration ist persistiert (kein erneutes Ableiten noetig).
    await vi.waitFor(async () => {
      const consent = JSON.parse(await readFile(join(pluginsDir, 'consent.json'), 'utf8'));
      expect(consent.legacy?.requested).toEqual([]);
    });
  });

  it('ignoriert Manifeste mit ungueltiger ID', async () => {
    await mkdir(join(pluginsDir, 'weird'), { recursive: true });
    await writeFile(join(pluginsDir, 'weird', 'package.json'), JSON.stringify({ name: '../escape', version: '1.0.0' }));
    const mgr = makeManager();
    await mgr.loadAll();
    expect(mgr.list()).toHaveLength(0);
  });
});

describe('Secret-Storage', () => {
  it('lehnt ungueltige IDs ab, bevor der Keystore geprueft wird', async () => {
    // Ohne Keystore-Override prueft secretSet zuerst die ID: der Aufruf darf weder
    // Electron laden noch eine Datei anlegen.
    const mgr = makeManager();
    await expect(mgr.secretSet('../evil', 'k', 'v')).rejects.toThrow(/Plugin-ID/);
    await expect(mgr.secretGet('../evil', 'k')).rejects.toThrow(/Plugin-ID/);
    expect(existsSync(join(pluginsDir, '.secrets'))).toBe(false);
  });

  const mockStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8').replace(/^enc:/, ''),
  };

  it('nutzt den injizierten Mock und speichert nur Ciphertext', async () => {
    await writePlugin('secretmock');
    const mgr = makeManager();
    mgr.setSafeStorageOverride(mockStorage as unknown as Electron.SafeStorage);
    await mgr.loadAll();

    await mgr.secretSet('secretmock', 'token', 'super-geheim');
    expect(await mgr.secretGet('secretmock', 'token')).toBe('super-geheim');

    const raw = await readFile(join(pluginsDir, '.secrets', 'secretmock.json'), 'utf8');
    expect(raw).not.toContain('super-geheim');
  });

  it('meldet einen nicht verfuegbaren Keystore explizit', async () => {
    await writePlugin('nosecret');
    const mgr = makeManager();
    mgr.setSafeStorageOverride(undefined);
    await mgr.loadAll();

    await expect(mgr.secretSet('nosecret', 'k', 'v')).rejects.toThrow(/Keystore/);
    expect(await mgr.secretGet('nosecret', 'k')).toBeUndefined();
  });

  it('verweigert das Speichern bei ungeschuetztem Linux-Backend (basic_text)', async () => {
    await writePlugin('basictext');
    const mgr = makeManager();
    mgr.setSafeStorageOverride({
      ...mockStorage,
      getSelectedStorageBackend: () => 'basic_text',
    } as unknown as Electron.SafeStorage);
    await mgr.loadAll();

    await expect(mgr.secretSet('basictext', 'k', 'v')).rejects.toThrow(/basic_text/);
    expect(await mgr.secretGet('basictext', 'k')).toBeUndefined();
  });

  it('liest mit sicherem Backend normal', async () => {
    await writePlugin('secretok');
    const mgr = makeManager();
    mgr.setSafeStorageOverride({
      ...mockStorage,
      getSelectedStorageBackend: () => 'gnome_libsecret',
    } as unknown as Electron.SafeStorage);
    await mgr.loadAll();

    await mgr.secretSet('secretok', 'k', 'v');
    expect(await mgr.secretGet('secretok', 'k')).toBe('v');
  });
});

describe('Symlink/Junction-Ausbruch', () => {
  /** Junctions funktionieren auf Windows ohne Admin-Rechte; symlink auf POSIX. */
  async function makeDirectoryLink(target: string, linkPath: string): Promise<boolean> {
    try {
      await symlink(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      return true;
    } catch {
      return false; // Plattform erlaubt es nicht (z. B. fehlende Rechte) -> Test ueberspringen.
    }
  }

  it('uninstall entfernt bei einem Link nur den Link, nicht das Ziel', async () => {
    await writeFile(join(outsideDir, 'daten.txt'), 'bleibt', 'utf8');
    const linked = await makeDirectoryLink(outsideDir, join(pluginsDir, 'verlinkt'));
    if (!linked) return;

    const mgr = makeManager();
    await mgr.uninstall('verlinkt');

    expect(existsSync(join(pluginsDir, 'verlinkt'))).toBe(false);
    expect(await readFile(join(outsideDir, 'daten.txt'), 'utf8')).toBe('bleibt');
  });

  it('Installation ueberschreibt bei einem Link das Ziel nicht', async () => {
    await writeFile(join(outsideDir, 'daten.txt'), 'bleibt', 'utf8');
    const linked = await makeDirectoryLink(outsideDir, join(pluginsDir, 'ziel'));
    if (!linked) return;

    const zipPath = await writeZip({
      'package.json': manifestFor('ziel'),
      'index.js': 'module.exports={register(){}};',
    });
    const mgr = makeManager();
    await mgr.installFromZip(zipPath);

    expect(await readFile(join(outsideDir, 'daten.txt'), 'utf8')).toBe('bleibt');
    expect(existsSync(join(pluginsDir, 'ziel', 'package.json'))).toBe(true);
  });
});

describe('Host-Faehigkeiten nur mit Zustimmung', () => {
  it('verweigert den Zugriff ohne Berechtigung und erlaubt ihn danach', async () => {
    await writePlugin('hostcap', {}, `api.ipc.handle('go', async () => api.terminal.open('h1'));`);
    await writeFile(join(pluginsDir, 'consent.json'), JSON.stringify({ hostcap: { requested: [] } }), 'utf8');
    const mgr = makeManager({ dialog: async () => false });
    await mgr.loadAll();

    expect((await mgr.invokeIpc({ plugin: 'hostcap', channel: 'go', payload: {} })).ok).toBe(false);
    await mgr.grantPermission('hostcap', 'terminal');
    expect((await mgr.invokeIpc({ plugin: 'hostcap', channel: 'go', payload: {} })).ok).toBe(true);
  });

  it('resolveConnectionConfig funktioniert weiter fuer freigegebene Plugins', async () => {
    await writePlugin(
      'hookok',
      {},
      `api.hooks.resolveConnectionConfig(async (host, next) => ({ ...(await next()), port: 2222 }));`,
    );
    await writeFile(join(pluginsDir, 'consent.json'), JSON.stringify({ hookok: { requested: [] } }), 'utf8');
    const mgr = makeManager();
    await mgr.loadAll();

    const config = await mgr.resolveConnectionConfig(makeHost(), async () => ({
      host: '1.2.3.4',
      port: 22,
      username: 'root',
    }));
    expect(config.port).toBe(2222);
  });

  it('jede Host-Faehigkeit verlangt ihre eigene Berechtigung', async () => {
    await writePlugin(
      'newcaps',
      {},
      `api.ipc.handle('hosts', async () => api.services.hosts.list());
       api.ipc.handle('exec', async () => api.ssh.exec('h1', 'id'));
       api.ipc.handle('sftp', async () => api.sftp.list('h1', '/'));`,
    );
    await writeFile(join(pluginsDir, 'consent.json'), JSON.stringify({ newcaps: { requested: [] } }), 'utf8');
    const mgr = makeManager({ dialog: async () => false });
    await mgr.loadAll();

    for (const channel of ['hosts', 'exec', 'sftp']) {
      const res = await mgr.invokeIpc({ plugin: 'newcaps', channel, payload: {} });
      expect(res.ok, channel).toBe(false);
      expect(res.error).toContain('Berechtigung');
    }
    expect(mgr.permissionsFor('newcaps')).toEqual([]);
  });

  it('exec-Berechtigung ist unabhaengig von terminal', async () => {
    await writePlugin('execperm', {}, `api.ipc.handle('run', async () => api.ssh.exec('h1', 'id'));`);
    await writeFile(join(pluginsDir, 'consent.json'), JSON.stringify({ execperm: { requested: [] } }), 'utf8');
    const mgr = makeManager({ dialog: async () => false });
    await mgr.loadAll();

    await mgr.grantPermission('execperm', 'terminal');
    const denied = await mgr.invokeIpc({ plugin: 'execperm', channel: 'run', payload: {} });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('exec');

    await mgr.grantPermission('execperm', 'exec');
    const granted = await mgr.invokeIpc({ plugin: 'execperm', channel: 'run', payload: {} });
    expect(granted.ok).toBe(true);
  });
});
