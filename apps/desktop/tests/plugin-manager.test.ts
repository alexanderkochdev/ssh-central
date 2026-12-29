import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { PluginManager, type PluginServices } from '../src/main/plugin/plugin-manager.js';
import { USER_SETTINGS_DEFAULTS, VAULT_SETTINGS_DEFAULTS, type Host } from '@ssh-central/ipc-contracts';

let dir: string;
let pluginsDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plugin-mgr-'));
  pluginsDir = join(dir, 'plugins');
  await mkdir(pluginsDir, { recursive: true });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  delete (globalThis as { __pluginLastChannel?: string }).__pluginLastChannel;
  delete (globalThis as { __pluginChannelEvents?: string[] }).__pluginChannelEvents;
});

function makeHost(overrides: Partial<Host> = {}): Host {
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
    ...overrides,
  };
}

function makeManager(dir: string, override?: Partial<PluginServices>): PluginManager {
  const base: PluginServices = {
    hosts: () => [],
    // Aus den Schema-Defaults ableiten, damit neue Settings die Fixture nicht brechen.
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
  return new PluginManager(dir, { ...base, ...override });
}

/**
 * Schreibt eine Freigabe (Zustimmung) in `consent.json`. Plugin-Code wird seit dem
 * Sicherheits-Hardening nur noch NACH einer Zustimmung geladen; bestehende Tests simulieren
 * damit eine bereits freigegebene Installation.
 */
async function approveInStore(name: string, requested: string[] = []): Promise<void> {
  const path = join(pluginsDir, 'consent.json');
  const data: Record<string, { requested: string[] }> = {};
  try {
    Object.assign(data, JSON.parse(await readFile(path, 'utf8')) as Record<string, { requested: string[] }>);
  } catch {
    // Noch keine Freigaben vorhanden.
  }
  data[name] = { requested };
  await writeFile(path, JSON.stringify(data), 'utf8');
}

async function installPlugin(name: string, registerBody: string): Promise<void> {
  const pdir = join(pluginsDir, name);
  await mkdir(pdir, { recursive: true });
  await writeFile(join(pdir, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js' }));
  await writeFile(join(pdir, 'index.js'), `module.exports = { register: function (api) { ${registerBody} } };`);
  await approveInStore(name);
}

describe('PluginManager', () => {
  it('laedt ein Plugin und registriert Tabs', async () => {
    await installPlugin('p1', `api.tabs.register({ id: 't', label: 'Tab' }, async () => ({ title: 'X', body: 'y' }));`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    expect(mgr.list()).toHaveLength(1);
    expect(mgr.list()[0]!.name).toBe('p1');
    expect(mgr.list()[0]!.tabs).toEqual([{ id: 't', label: 'Tab' }]);
    expect(await mgr.getTab('p1', 't')).toEqual({ title: 'X', body: 'y' });
  });

  it('laedt ein Plugin ohne Manifest nicht', async () => {
    await mkdir(join(pluginsDir, 'kein-plugin'), { recursive: true });
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();
    expect(mgr.list()).toHaveLength(0);
  });

  it('resolveConnectionConfig erweitert die Config per next()', async () => {
    await installPlugin(
      'p2',
      `api.hooks.resolveConnectionConfig(async (host, next) => { const c = await next(); return { ...c, port: 2222 }; });`,
    );
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const config = await mgr.resolveConnectionConfig(makeHost(), async () => ({
      host: '1.2.3.4',
      port: 22,
      username: 'root',
    }));
    expect(config.port).toBe(2222);
    expect(config.host).toBe('1.2.3.4');
  });

  it('resolveConnectionConfig ueberschreibt ohne next()', async () => {
    await installPlugin(
      'p3',
      `api.hooks.resolveConnectionConfig(async () => ({ host: 'override', port: 1, username: 'o' }));`,
    );
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const config = await mgr.resolveConnectionConfig(makeHost(), async () => {
      throw new Error('Base darf nicht aufgerufen werden.');
    });
    expect(config.host).toBe('override');
  });

  it('events.on empfängt emit()', async () => {
    await installPlugin('p4', `api.events.on((c) => { globalThis.__pluginLastChannel = c; });`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    mgr.emit('ssh:event', { type: 'sessionStatus' });
    expect((globalThis as { __pluginLastChannel?: string }).__pluginLastChannel).toBe('ssh:event');
  });

  it('installFromZip entpackt und installiert ein Plugin', async () => {
    const zip = new AdmZip();
    zip.addFile('package.json', Buffer.from(JSON.stringify({ name: 'zipped', version: '2.0.0', main: 'index.js' })));
    zip.addFile('index.js', Buffer.from(`module.exports = { register: function () {} };`));
    const zipPath = join(dir, 'plugin.zip');
    zip.writeZip(zipPath);

    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();
    expect(mgr.list()).toHaveLength(0);

    await mgr.installFromZip(zipPath);
    await mgr.loadAll();
    expect(mgr.list()).toHaveLength(1);
    expect(mgr.list()[0]!.name).toBe('zipped');
  });

  it('uninstall entfernt ein Plugin', async () => {
    await installPlugin('p1', ``);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();
    expect(mgr.list()).toHaveLength(1);

    await mgr.uninstall('p1');
    await mgr.loadAll();
    expect(mgr.list()).toHaveLength(0);
  });

  it('ipc.handle registriert einen Request/Response-Kanal', async () => {
    await installPlugin('p5', `api.ipc.handle('ping', async () => 'pong');`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const res = await mgr.invokeIpc({ plugin: 'p5', channel: 'ping', payload: {} });
    expect(res.ok).toBe(true);
    expect(res.value).toBe('pong');
  });

  it('liefert eine Fehlerantwort fuer einen unbekannten Kanal', async () => {
    await installPlugin('p6', ``);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const res = await mgr.invokeIpc({ plugin: 'p6', channel: 'nope', payload: {} });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('nicht registriert');
  });

  it('storage speichert und liest Werte dauerhaft', async () => {
    await installPlugin('p7', ``);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    await mgr.storageSet('p7', 'note', 'hallo');
    expect(await mgr.storageGet('p7', 'note')).toBe('hallo');
    await mgr.storageDelete('p7', 'note');
    expect(await mgr.storageGet('p7', 'note')).toBeUndefined();
  });

  it('Berechtigungen lassen sich erteilen und widerrufen', async () => {
    await installPlugin('p8', ``);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    expect(mgr.permissionsFor('p8')).toEqual([]);
    await mgr.grantPermission('p8', 'terminal');
    expect(mgr.permissionsFor('p8')).toContain('terminal');
    await mgr.revokePermission('p8', 'terminal');
    expect(mgr.permissionsFor('p8')).not.toContain('terminal');
  });

  it('Host-Faehigkeit ohne Permission wird abgelehnt', async () => {
    await installPlugin('p9', `api.ipc.handle('go', async () => { await api.terminal.open('h1'); return 'ok'; });`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const denied = await mgr.invokeIpc({ plugin: 'p9', channel: 'go', payload: {} });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Berechtigung');

    await mgr.grantPermission('p9', 'terminal');
    const granted = await mgr.invokeIpc({ plugin: 'p9', channel: 'go', payload: {} });
    expect(granted.ok).toBe(true);
    expect(granted.value).toBe('ok');
  });

  it('secrets werfen ohne System-Keystore (kein safeStorage verfügbar)', async () => {
    await installPlugin('p10', ``);
    const mgr = makeManager(pluginsDir);
    // Deterministisch: SafeStorage deaktivieren, unabhaengig vom Host-Keystore.
    mgr.setSafeStorageOverride(undefined);
    await mgr.loadAll();

    await expect(mgr.secretSet('p10', 'k', 'v')).rejects.toThrow(/Keystore|verfügbar/);
  });

  it('Berechtigungs-Prompt erteilt beim ersten Zugriff (Zustimmung)', async () => {
    await installPlugin('p11', `api.ipc.handle('go', async () => { await api.terminal.open('h1'); return 'ok'; });`);
    const mgr = makeManager(pluginsDir, { dialog: async () => true });
    await mgr.loadAll();

    const res = await mgr.invokeIpc({ plugin: 'p11', channel: 'go', payload: {} });
    expect(res.ok).toBe(true);
    expect(res.value).toBe('ok');
    expect(mgr.permissionsFor('p11')).toContain('terminal');
  });

  it('windows.openTerminal verlangt terminal + windows Berechtigung', async () => {
    await installPlugin('w1', `api.ipc.handle('go', async () => api.windows.openTerminal('h1', { command: 'top' }));`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const denied = await mgr.invokeIpc({ plugin: 'w1', channel: 'go', payload: {} });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Berechtigung');

    await mgr.grantPermission('w1', 'windows');
    const noTerminal = await mgr.invokeIpc({ plugin: 'w1', channel: 'go', payload: {} });
    expect(noTerminal.ok).toBe(false);
    expect(noTerminal.error).toContain('terminal');

    await mgr.grantPermission('w1', 'terminal');
    const granted = await mgr.invokeIpc({ plugin: 'w1', channel: 'go', payload: {} });
    expect(granted.ok).toBe(true);
    expect(granted.value).toEqual({ id: 'tw', sessionId: 's' });
  });

  it('windows.openSftp verlangt sftp + windows Berechtigung', async () => {
    await installPlugin('w2', `api.ipc.handle('go', async () => api.windows.openSftp('h1'));`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    await mgr.grantPermission('w2', 'windows');
    const noSftp = await mgr.invokeIpc({ plugin: 'w2', channel: 'go', payload: {} });
    expect(noSftp.ok).toBe(false);
    expect(noSftp.error).toContain('sftp');

    await mgr.grantPermission('w2', 'sftp');
    const granted = await mgr.invokeIpc({ plugin: 'w2', channel: 'go', payload: {} });
    expect(granted.ok).toBe(true);
    expect(granted.value).toEqual({ id: 'sw' });
  });

  it('windows.closeWindow verlangt windows Berechtigung', async () => {
    await installPlugin('w3', `api.ipc.handle('go', async () => api.windows.closeWindow('tw'));`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const denied = await mgr.invokeIpc({ plugin: 'w3', channel: 'go', payload: {} });
    expect(denied.ok).toBe(false);

    await mgr.grantPermission('w3', 'windows');
    const granted = await mgr.invokeIpc({ plugin: 'w3', channel: 'go', payload: {} });
    expect(granted.ok).toBe(true);
  });

  it('api.log erfasst Log-Eintraege (US-9.2)', async () => {
    await installPlugin('p12', `api.log.info('hallo'); api.log.warn('achtung');`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const logs = mgr.getLogs('p12');
    expect(logs).toHaveLength(2);
    expect(logs[0]!.level).toBe('info');
    expect(logs[0]!.message).toBe('hallo');
    expect(logs[1]!.level).toBe('warn');
  });

  it('laedt Plugins mit ESM/esbuild-Interop (default-Wrapper)', async () => {
    const pdir = join(pluginsDir, 'esmplugin');
    await mkdir(pdir, { recursive: true });
    await writeFile(
      join(pdir, 'package.json'),
      JSON.stringify({ name: 'esmplugin', version: '1.0.0', main: 'index.js' }),
    );
    await writeFile(
      join(pdir, 'index.js'),
      `module.exports = { default: { register: function (api) { api.tabs.register({ id: 't', label: 'T' }, async () => ({ title: 'X', body: 'y' })); } } };`,
    );
    await approveInStore('esmplugin');
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    expect(mgr.list()).toHaveLength(1);
    expect(mgr.list()[0]!.name).toBe('esmplugin');
    expect(await mgr.getTab('esmplugin', 't')).toEqual({ title: 'X', body: 'y' });
  });

  it('getTab liefert fuer UI-Plugins die volle plugin://-URL (rel. Pfad des Providers)', async () => {
    const pdir = join(pluginsDir, 'uiplugin');
    await mkdir(pdir, { recursive: true });
    await writeFile(
      join(pdir, 'package.json'),
      JSON.stringify({
        name: 'uiplugin',
        version: '1.0.0',
        main: 'index.js',
        sshCentral: { ui: { entry: 'ui/index.html' } },
      }),
    );
    await writeFile(
      join(pdir, 'index.js'),
      `module.exports = { register: function (api) { api.tabs.register({ id: 't', label: 'T' }, async () => ({ title: 'X', url: 'ui/index.html' })); } };`,
    );
    await approveInStore('uiplugin');
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const tab = await mgr.getTab('uiplugin', 't');
    expect(tab.url).toBe('plugin://uiplugin/ui/index.html');
  });

  it('getTab loest eine relative Provider-URL gegen plugin:// auf (kein "Bad request")', async () => {
    const pdir = join(pluginsDir, 'relurl');
    await mkdir(pdir, { recursive: true });
    await writeFile(join(pdir, 'package.json'), JSON.stringify({ name: 'relurl', version: '1.0.0', main: 'index.js' }));
    await writeFile(
      join(pdir, 'index.js'),
      `module.exports = { register: function (api) { api.tabs.register({ id: 't', label: 'T' }, async () => ({ title: 'X', url: 'ui/extra.html' })); } };`,
    );
    await approveInStore('relurl');
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const tab = await mgr.getTab('relurl', 't');
    expect(tab.url).toBe('plugin://relurl/ui/extra.html');
  });

  it('windows.openPanel loest eine relative URL gegen plugin:// auf', async () => {
    const opened: string[] = [];
    await installPlugin('wpanel', `api.ipc.handle('go', async () => api.windows.openPanel('ui/extra.html'));`);
    const mgr = makeManager(pluginsDir, {
      openWindow: async (url) => {
        opened.push(url);
        return { id: 'p' };
      },
    });
    await mgr.loadAll();
    await mgr.grantPermission('wpanel', 'windows');

    const res = await mgr.invokeIpc({ plugin: 'wpanel', channel: 'go', payload: {} });
    expect(res.ok).toBe(true);
    expect(opened).toEqual(['plugin://wpanel/ui/extra.html']);
  });

  it('api.settings.getAll verlangt die "settings"-Permission und liefert User+Vault', async () => {
    await installPlugin('s1', `api.ipc.handle('go', async () => api.settings.getAll());`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const denied = await mgr.invokeIpc({ plugin: 's1', channel: 'go', payload: {} });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Berechtigung');

    await mgr.grantPermission('s1', 'settings');
    const granted = await mgr.invokeIpc({ plugin: 's1', channel: 'go', payload: {} });
    expect(granted.ok).toBe(true);
    expect(granted.value).toMatchObject({
      user: { language: USER_SETTINGS_DEFAULTS.language, theme: USER_SETTINGS_DEFAULTS.theme },
      vault: { autoLockMinutes: VAULT_SETTINGS_DEFAULTS.autoLockMinutes },
    });
  });

  it('Storage persistiert ueber Instanzen (write-through, Punkt 2)', async () => {
    await installPlugin('p13', ``);
    const mgr1 = makeManager(pluginsDir);
    await mgr1.loadAll();
    await mgr1.storageSet('p13', 'note', 'hallo');

    const mgr2 = makeManager(pluginsDir);
    await mgr2.loadAll();
    expect(await mgr2.storageGet('p13', 'note')).toBe('hallo');
  });

  it('clearPluginData invalidiert den Storage-Cache (Punkt 2)', async () => {
    await installPlugin('p14', ``);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();
    await mgr.storageSet('p14', 'note', 'x');
    expect(await mgr.storageGet('p14', 'note')).toBe('x');

    await mgr.clearPluginData('p14');
    expect(await mgr.storageGet('p14', 'note')).toBeUndefined();
  });

  it('beendet einen haengenden IPC-Handler nach Timeout (Punkt 4)', async () => {
    await installPlugin('hang', `api.ipc.handle('go', () => new Promise(() => {}));`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    vi.useFakeTimers();
    const promise = mgr.invokeIpc({ plugin: 'hang', channel: 'go', payload: {} });
    await vi.advanceTimersByTimeAsync(10100);
    const res = await promise;
    vi.useRealTimers();

    expect(res.ok).toBe(false);
    expect(res.error).toContain('Zeitlimit');
  });

  it('beendet einen haengenden resolveConnectionConfig-Hook nach Timeout (Punkt 4)', async () => {
    await installPlugin('hangcfg', `api.hooks.resolveConnectionConfig(() => new Promise(() => {}));`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    vi.useFakeTimers();
    const promise = mgr.resolveConnectionConfig(makeHost(), async () => ({
      host: '1.2.3.4',
      port: 22,
      username: 'root',
    }));
    // Rejection-Handler VOR dem Voranschritt anhaengen, sonst gilt die Rejection als unhandled.
    const assertion = expect(promise).rejects.toThrow(/Zeitlimit/);
    await vi.advanceTimersByTimeAsync(10100);
    vi.useRealTimers();
    await assertion;
  });

  it('listet deaktivierte Plugins mit enabled=false, registriert sie aber nicht', async () => {
    const pdir = join(pluginsDir, 'disabled');
    await mkdir(pdir, { recursive: true });
    await writeFile(
      join(pdir, 'package.json'),
      JSON.stringify({ name: 'disabled', version: '1.0.0', main: 'index.js', sshCentral: { enabled: false } }),
    );
    await writeFile(
      join(pdir, 'index.js'),
      `module.exports = { register: function (api) { api.tabs.register({ id: 't', label: 'T' }, async () => ({ title: 'X', body: 'y' })); } };`,
    );
    await approveInStore('disabled');
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    expect(mgr.list()).toHaveLength(1);
    expect(mgr.list()[0]!.name).toBe('disabled');
    expect(mgr.list()[0]!.enabled).toBe(false);
    // Deaktiviert => nicht registriert => Tab nicht verfuegbar.
    await expect(mgr.getTab('disabled', 't')).rejects.toThrow(/nicht gefunden/);

    // Wieder aktivieren => registriert und Tab verfuegbar.
    await mgr.setEnabled('disabled', true);
    expect(mgr.list()[0]!.enabled).toBe(true);
    expect(await mgr.getTab('disabled', 't')).toEqual({ title: 'X', body: 'y' });
  });

  it('api.services.hosts.list/get verlangen die "hosts"-Permission', async () => {
    await installPlugin(
      'hc1',
      `api.ipc.handle('list', async () => (await api.services.hosts.list()).length);
       api.ipc.handle('get', async () => (await api.services.hosts.get('h1'))?.name ?? null);`,
    );
    const mgr = makeManager(pluginsDir, { hosts: () => [makeHost()] });
    await mgr.loadAll();

    const denied = await mgr.invokeIpc({ plugin: 'hc1', channel: 'list', payload: {} });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Berechtigung');

    await mgr.grantPermission('hc1', 'hosts');
    expect((await mgr.invokeIpc({ plugin: 'hc1', channel: 'list', payload: {} })).value).toBe(1);
    expect((await mgr.invokeIpc({ plugin: 'hc1', channel: 'get', payload: {} })).value).toBe('Web');
  });

  it('api.ssh.exec verlangt "exec", validiert Argumente und begrenzt den Timeout', async () => {
    const calls: Array<{ hostId: string; command: string; timeoutMs?: number }> = [];
    await installPlugin('x1', `api.ipc.handle('run', async (req) => api.ssh.exec(req.hostId, req.command, req.opts));`);
    const mgr = makeManager(pluginsDir, {
      exec: async (hostId, command, timeoutMs) => {
        calls.push({ hostId, command, timeoutMs });
        return { hostId, success: true, exitCode: 0, output: 'ok' };
      },
    });
    await mgr.loadAll();

    const denied = await mgr.invokeIpc({
      plugin: 'x1',
      channel: 'run',
      payload: { hostId: 'h1', command: 'uptime' },
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Berechtigung');

    await mgr.grantPermission('x1', 'exec');
    const res = await mgr.invokeIpc({
      plugin: 'x1',
      channel: 'run',
      payload: { hostId: 'h1', command: 'uptime' },
    });
    expect(res.ok).toBe(true);
    expect(res.value).toMatchObject({ hostId: 'h1', success: true, output: 'ok' });
    expect(calls[0]).toEqual({ hostId: 'h1', command: 'uptime', timeoutMs: 30_000 });

    await mgr.invokeIpc({
      plugin: 'x1',
      channel: 'run',
      payload: { hostId: 'h1', command: 'uptime', opts: { timeoutMs: 10_000_000 } },
    });
    expect(calls[1]!.timeoutMs).toBe(600_000);

    const emptyHost = await mgr.invokeIpc({
      plugin: 'x1',
      channel: 'run',
      payload: { hostId: '  ', command: 'uptime' },
    });
    expect(emptyHost.ok).toBe(false);
    expect(emptyHost.error).toContain('hostId');

    const badTimeout = await mgr.invokeIpc({
      plugin: 'x1',
      channel: 'run',
      payload: { hostId: 'h1', command: 'uptime', opts: { timeoutMs: -5 } },
    });
    expect(badTimeout.ok).toBe(false);
    expect(badTimeout.error).toContain('timeoutMs');
  });

  it('api.ssh.listSessions verlangt "terminal"', async () => {
    const sessions = [{ id: 's1', hostId: 'h1', status: 'connected' as const, title: 'root@1.2.3.4', startedAt: 1 }];
    await installPlugin('ss1', `api.ipc.handle('list', async () => api.ssh.listSessions());`);
    const mgr = makeManager(pluginsDir, { listSessions: () => sessions });
    await mgr.loadAll();

    const denied = await mgr.invokeIpc({ plugin: 'ss1', channel: 'list', payload: {} });
    expect(denied.ok).toBe(false);

    await mgr.grantPermission('ss1', 'terminal');
    const res = await mgr.invokeIpc({ plugin: 'ss1', channel: 'list', payload: {} });
    expect(res.ok).toBe(true);
    expect(res.value).toEqual(sessions);
  });

  it('api.terminal.open reicht ein command an die Host-Session durch (nicht-interaktiv)', async () => {
    const commands: Array<string | undefined> = [];
    await installPlugin('tc1', `api.ipc.handle('go', async () => api.terminal.open('h1', { command: 'uptime' }));`);
    const mgr = makeManager(pluginsDir, {
      openTerminal: async (_hostId, command) => {
        commands.push(command);
        return { sessionId: 's1' };
      },
    });
    await mgr.loadAll();
    await mgr.grantPermission('tc1', 'terminal');

    const res = await mgr.invokeIpc({ plugin: 'tc1', channel: 'go', payload: {} });
    expect(res.ok).toBe(true);
    expect(res.value).toEqual({ sessionId: 's1' });
    expect(commands).toEqual(['uptime']);
  });

  it('api.sftp CRUD- und Datei-Operationen verlangen "sftp" und delegieren', async () => {
    const calls: unknown[][] = [];
    const entry = { name: 'etc', path: '/etc', isDirectory: true };
    await installPlugin(
      'sf1',
      `api.ipc.handle('run', async (req) => {
        switch (req.op) {
          case 'list': return api.sftp.list('h1', '/etc');
          case 'stat': return api.sftp.stat('h1', '/etc/hosts');
          case 'mkdir': await api.sftp.mkdir('h1', '/new'); return 'ok';
          case 'rename': await api.sftp.rename('h1', '/a', '/b'); return 'ok';
          case 'remove': await api.sftp.remove('h1', '/a'); return 'ok';
          case 'read': return api.sftp.readFile('h1', '/a.txt', { encoding: 'base64' });
          case 'write': await api.sftp.writeFile('h1', '/a.txt', 'ZGF0YQ==', { encoding: 'base64' }); return 'ok';
          default: return null;
        }
      });`,
    );
    const mgr = makeManager(pluginsDir, {
      sftpList: async (hostId, path) => {
        calls.push(['list', hostId, path]);
        return [entry];
      },
      sftpStat: async (hostId, path) => {
        calls.push(['stat', hostId, path]);
        return { name: 'hosts', path: '/etc/hosts', isDirectory: false, size: 3 };
      },
      sftpMkdir: async (hostId, path) => void calls.push(['mkdir', hostId, path]),
      sftpRename: async (hostId, oldPath, newPath) => void calls.push(['rename', hostId, oldPath, newPath]),
      sftpRemove: async (hostId, path) => void calls.push(['remove', hostId, path]),
      sftpReadFile: async (hostId, path, encoding) => {
        calls.push(['read', hostId, path, encoding]);
        return 'ZGF0YQ==';
      },
      sftpWriteFile: async (hostId, path, data, encoding) => {
        calls.push(['write', hostId, path, data, encoding]);
      },
    });
    await mgr.loadAll();

    const denied = await mgr.invokeIpc({ plugin: 'sf1', channel: 'run', payload: { op: 'list' } });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Berechtigung');

    await mgr.grantPermission('sf1', 'sftp');
    const run = (op: string) => mgr.invokeIpc({ plugin: 'sf1', channel: 'run', payload: { op } });

    expect((await run('list')).value).toEqual([entry]);
    expect((await run('stat')).value).toMatchObject({ name: 'hosts', path: '/etc/hosts', isDirectory: false });
    expect((await run('mkdir')).ok).toBe(true);
    expect((await run('rename')).ok).toBe(true);
    expect((await run('remove')).ok).toBe(true);
    expect((await run('read')).value).toBe('ZGF0YQ==');
    expect((await run('write')).ok).toBe(true);
    expect(calls).toEqual([
      ['list', 'h1', '/etc'],
      ['stat', 'h1', '/etc/hosts'],
      ['mkdir', 'h1', '/new'],
      ['rename', 'h1', '/a', '/b'],
      ['remove', 'h1', '/a'],
      ['read', 'h1', '/a.txt', 'base64'],
      ['write', 'h1', '/a.txt', 'ZGF0YQ==', 'base64'],
    ]);
  });

  it('api.sftp validiert Pfade und Kodierung', async () => {
    await installPlugin(
      'sf2',
      `api.ipc.handle('list', async () => api.sftp.list('h1', ''));
       api.ipc.handle('read', async (req) => api.sftp.readFile('h1', '/a', { encoding: req }));`,
    );
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();
    await mgr.grantPermission('sf2', 'sftp');

    const emptyPath = await mgr.invokeIpc({ plugin: 'sf2', channel: 'list', payload: {} });
    expect(emptyPath.ok).toBe(false);
    expect(emptyPath.error).toContain('path');

    const badEncoding = await mgr.invokeIpc({ plugin: 'sf2', channel: 'read', payload: 'latin1' });
    expect(badEncoding.ok).toBe(false);
    expect(badEncoding.error).toContain('encoding');
  });

  it('events.on(channel, listener) empfaengt nur den gewaehlten Channel', async () => {
    await installPlugin(
      'ev1',
      `api.events.on('ssh:event', (payload) => {
        globalThis.__pluginChannelEvents = (globalThis.__pluginChannelEvents ?? []).concat(payload.type);
      });`,
    );
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    mgr.emit('sftp:event', { type: 'connectionClosed' });
    mgr.emit('ssh:event', { type: 'sessionClosed', sessionId: 's1' });
    mgr.emit('vault:event', { type: 'locked' });

    expect((globalThis as { __pluginChannelEvents?: string[] }).__pluginChannelEvents).toEqual(['sessionClosed']);
  });

  it('api.ssh.exec reicht stdin durch und validiert es', async () => {
    const calls: Array<{ timeoutMs?: number; stdin?: string }> = [];
    await installPlugin('x2', `api.ipc.handle('run', async (req) => api.ssh.exec('h1', 'cat', req));`);
    const mgr = makeManager(pluginsDir, {
      exec: async (hostId, _command, timeoutMs, stdin) => {
        calls.push({ timeoutMs, stdin });
        return { hostId, success: true, exitCode: 0, output: '' };
      },
    });
    await mgr.loadAll();
    await mgr.grantPermission('x2', 'exec');

    const ok = await mgr.invokeIpc({ plugin: 'x2', channel: 'run', payload: { stdin: 'hallo\n' } });
    expect(ok.ok).toBe(true);
    expect(calls).toEqual([{ timeoutMs: 30_000, stdin: 'hallo\n' }]);

    const bad = await mgr.invokeIpc({ plugin: 'x2', channel: 'run', payload: { stdin: 123 } });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('stdin');
  });

  it('api.sftp.remove reicht recursive durch und validiert es', async () => {
    const calls: unknown[][] = [];
    await installPlugin('sf3', `api.ipc.handle('run', async (req) => api.sftp.remove('h1', '/d', req));`);
    const mgr = makeManager(pluginsDir, {
      sftpRemove: async (hostId, path, recursive) => {
        calls.push([hostId, path, recursive]);
      },
    });
    await mgr.loadAll();
    await mgr.grantPermission('sf3', 'sftp');

    expect((await mgr.invokeIpc({ plugin: 'sf3', channel: 'run', payload: { recursive: true } })).ok).toBe(true);
    expect((await mgr.invokeIpc({ plugin: 'sf3', channel: 'run', payload: {} })).ok).toBe(true);
    expect(calls).toEqual([
      ['h1', '/d', true],
      ['h1', '/d', false],
    ]);

    const bad = await mgr.invokeIpc({ plugin: 'sf3', channel: 'run', payload: { recursive: 'yes' } });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('recursive');
  });

  it('api.ssh.openSession/run/closeSession nutzen eine persistente Shell-Session', async () => {
    const listeners = new Map<string, (chunk: string) => void>();
    const writes: string[] = [];
    const closed: string[] = [];
    await installPlugin(
      'sh1',
      `api.ipc.handle('start', async () => api.ssh.openSession('h1'));
       api.ipc.handle('run', async (req) => api.ssh.run(req.sessionId, req.command, req.opts));
       api.ipc.handle('close', async (req) => { await api.ssh.closeSession(req.sessionId); return 'ok'; });`,
    );
    const mgr = makeManager(pluginsDir, {
      openTerminal: async () => ({ sessionId: 'shell-1' }),
      writeTerminal: async (_sessionId, data) => {
        writes.push(data);
        if (data.startsWith('exec ')) {
          queueMicrotask(() => listeners.get('shell-1')?.('\x1b]7717;ssh-central;ready\x07'));
        }
        const match = /ssh-central;%s;%s\\007' '([0-9a-f]+)'/.exec(data);
        if (match?.[1]) {
          const token = match[1];
          const listener = listeners.get('shell-1');
          queueMicrotask(() => listener?.(`ok\x1b]7717;ssh-central;${token};0\x07`));
        }
      },
      onTerminalData: (sessionId, listener) => {
        listeners.set(sessionId, listener);
        return () => listeners.delete(sessionId);
      },
      onTerminalClose: () => () => {},
      closeTerminal: async (sessionId) => {
        closed.push(sessionId);
      },
    });
    await mgr.loadAll();
    await mgr.grantPermission('sh1', 'terminal');

    const started = await mgr.invokeIpc({ plugin: 'sh1', channel: 'start', payload: {} });
    expect(started).toMatchObject({ ok: true, value: { sessionId: 'shell-1' } });
    expect(writes.some((w) => w.includes('stty -echo'))).toBe(true);

    const run1 = await mgr.invokeIpc({
      plugin: 'sh1',
      channel: 'run',
      payload: { sessionId: 'shell-1', command: 'cd /tmp' },
    });
    expect(run1).toMatchObject({ ok: true, value: { success: true, exitCode: 0, output: 'ok' } });

    const runUnknown = await mgr.invokeIpc({
      plugin: 'sh1',
      channel: 'run',
      payload: { sessionId: 'unknown', command: 'ls' },
    });
    expect(runUnknown.ok).toBe(false);
    expect(runUnknown.error).toContain('Shell-Session');

    const closedRes = await mgr.invokeIpc({
      plugin: 'sh1',
      channel: 'close',
      payload: { sessionId: 'shell-1' },
    });
    expect(closedRes.ok).toBe(true);
    expect(closed).toEqual(['shell-1']);
  });

  it('api.windows.attachSession zeigt nur eigene Sessions und nimmt Eingaben nur waehrend eines Kommandos an', async () => {
    const steps: string[] = [];
    let onData: (chunk: string) => void = () => {};
    const closeListeners: Array<() => void> = [];
    await installPlugin(
      'win1',
      `api.ipc.handle('start', async () => api.ssh.openSession('h1'));
       api.ipc.handle('attach', async (req) => api.windows.attachSession(req.sessionId, req.opts));
       api.ipc.handle('run', async (req) => api.ssh.run(req.sessionId, 'ls', { label: 'ls -la' }));`,
    );
    const mgr = makeManager(pluginsDir, {
      openTerminal: async () => ({ sessionId: 'shell-1' }),
      writeTerminal: async (_sessionId, data) => {
        if (data.startsWith('exec ')) queueMicrotask(() => onData('\x1b]7717;ssh-central;ready\x07'));
        const token = /ssh-central;%s;%s\\007' '([0-9a-f]+)'/.exec(data)?.[1];
        if (token) {
          steps.push('command');
          queueMicrotask(() => onData(`\x1b]7717;ssh-central;${token};0\x07`));
        }
      },
      onTerminalData: (_sessionId, listener) => {
        onData = listener;
        return () => {};
      },
      onTerminalClose: (_sessionId, listener) => {
        closeListeners.push(() => listener());
        return () => {};
      },
      setTerminalInput: (_sessionId, isAllowed) => void steps.push(isAllowed ? 'unlock' : 'lock'),
      showInTerminal: (_sessionId, text) => void steps.push(text.includes('$ ls -la') ? 'label' : 'notice'),
      clearTerminalReplay: () => void steps.push('clear'),
      attachTerminalWindow: async (hostId, sessionId, shouldFocus) => {
        steps.push(`attach ${hostId} ${sessionId} ${shouldFocus}`);
        return { id: 'w1' };
      },
    });
    await mgr.loadAll();
    await mgr.grantPermission('win1', 'terminal');
    await mgr.grantPermission('win1', 'windows');
    const invoke = (channel: string, payload: object) => mgr.invokeIpc({ plugin: 'win1', channel, payload });

    await invoke('start', {});
    expect(steps.splice(0)).toEqual(['lock', 'command', 'clear']);

    const opts = { focus: false };
    expect(await invoke('attach', { sessionId: 'shell-1', opts })).toMatchObject({ ok: true, value: { id: 'w1' } });
    await invoke('attach', { sessionId: 'shell-1' });
    expect(steps.splice(0)).toEqual(['notice', 'attach h1 shell-1 false', 'attach h1 shell-1 true']);

    await invoke('run', { sessionId: 'shell-1' });
    expect(steps.splice(0)).toEqual(['label', 'unlock', 'command', 'lock']);

    expect((await invoke('attach', { sessionId: 'foreign' })).ok).toBe(false);
    closeListeners.forEach((listener) => listener());
    expect((await invoke('run', { sessionId: 'shell-1' })).error).toContain('Shell-Session');
  });

  it('api.ssh.openSession verlangt die "terminal"-Permission', async () => {
    await installPlugin('sh2', `api.ipc.handle('start', async () => api.ssh.openSession('h1'));`);
    const mgr = makeManager(pluginsDir);
    await mgr.loadAll();

    const denied = await mgr.invokeIpc({ plugin: 'sh2', channel: 'start', payload: {} });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Berechtigung');
  });
});
