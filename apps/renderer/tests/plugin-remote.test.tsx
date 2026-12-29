// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import {
  PLUGIN_OPTIONS_DEFAULTS,
  type PluginInfo,
  type PluginInstallPreview,
  type PluginRemoteErrorCode,
  type PluginUpdateStatus,
  type TransferInfo,
} from '@ssh-central/ipc-contracts';
import App from '../src/App.js';
import { PluginTokenSection } from '../src/components/settings/PluginTokenSection.js';
import { store } from '../src/store/index.js';
import { addNotification, clearNotifications, syncSftpProgress } from '../src/store/notificationsSlice.js';
import { usePluginsStore } from '../src/store/plugins-store.js';
import { useSettingsStore } from '../src/store/settings-store.js';
import { useVaultStore } from '../src/store/vault-store.js';

vi.mock('../src/features/sftp/SftpWindow.js', () => ({ SftpWindow: () => <div>SFTP-Fenster</div> }));

const URL = 'https://github.com/acme/demo';
const TICKET = 'ticket-1';
const initialPlugins = usePluginsStore.getState();
const initialSettings = useSettingsStore.getState();
const initialVault = useVaultStore.getState();

function plugin(patch: Partial<PluginInfo> = {}): PluginInfo {
  return {
    name: 'demo',
    version: '1.0.0',
    enabled: true,
    tabs: [],
    hasUi: false,
    permissions: [],
    requestedPermissions: [],
    approved: true,
    options: { ...PLUGIN_OPTIONS_DEFAULTS },
    repo: 'acme/demo',
    ...patch,
  };
}

function preview(patch: Partial<PluginInstallPreview> = {}): PluginInstallPreview {
  return {
    ticket: TICKET,
    name: 'demo',
    version: '1.1.0',
    description: 'Zeigt den Serverstatus',
    currentVersion: null,
    repo: 'acme/demo',
    releaseUrl: `${URL}/releases/tag/v1.1.0`,
    sizeBytes: 2048,
    requestedPermissions: ['hosts', 'exec'],
    addedPermissions: ['hosts', 'exec'],
    replacesRepo: null,
    replacesUnknownSource: false,
    ...patch,
  };
}

function update(patch: Partial<PluginUpdateStatus> = {}): PluginUpdateStatus {
  return { name: 'demo', current: '1.0.0', repo: 'acme/demo', latest: '1.1.0', available: true, ...patch };
}

function failed(error: PluginRemoteErrorCode, patch: Partial<PluginUpdateStatus> = {}): PluginUpdateStatus {
  return update({ latest: null, available: false, error, ...patch });
}

function mockApi({
  plugins = [] as PluginInfo[],
  updates = [] as PluginUpdateStatus[],
  prepared = preview(),
}: { plugins?: PluginInfo[]; updates?: PluginUpdateStatus[]; prepared?: PluginInstallPreview } = {}) {
  let installed = plugins;
  const unsubscribe = () => undefined;
  const pluginsApi = {
    list: vi.fn(async () => installed),
    prepareRemote: vi.fn().mockResolvedValue({ ok: true, value: prepared }),
    commitRemote: vi.fn(async () => {
      installed = [
        ...installed.filter(({ name }) => name !== prepared.name),
        plugin({ name: prepared.name, version: prepared.version, repo: prepared.repo }),
      ];
      return { ok: true, value: installed } as unknown;
    }),
    cancelRemote: vi.fn().mockResolvedValue(undefined),
    checkUpdates: vi.fn().mockResolvedValue(updates),
    tokenStatus: vi.fn().mockResolvedValue({ configured: false }),
    setToken: vi.fn().mockResolvedValue({ ok: true, value: { configured: true } }),
    clearToken: vi.fn().mockResolvedValue({ configured: false }),
  };
  const api = {
    plugins: pluginsApi,
    onEvent: vi.fn(() => unsubscribe),
    app: { getVersion: vi.fn().mockResolvedValue('1.6.0') },
    settings: { onChanged: vi.fn(() => unsubscribe) },
    update: {
      check: vi.fn().mockResolvedValue({ available: false, latest: null }),
      onState: vi.fn(() => unsubscribe),
      open: vi.fn(),
    },
    vault: {
      status: vi.fn().mockResolvedValue({ status: 'locked', exists: true, fileName: 'main.kdbx' }),
      list: vi.fn().mockResolvedValue([{ name: 'main', exists: true, active: true }]),
    },
  };
  (window as unknown as Record<string, unknown>).api = api;
  return { ...pluginsApi, open: api.update.open };
}

/** App mit gesperrtem Tresor: alle Plugin-Wege muessen dort schon funktionieren. */
function renderApp() {
  return render(
    <Provider store={store}>
      <App />
    </Provider>,
  );
}

async function openPluginsDialog() {
  const view = renderApp();
  await waitFor(() => expect(usePluginsStore.getState().checking).toBe(false));
  act(() => usePluginsStore.getState().openDialog());
  await screen.findByRole('dialog', { name: 'Plugins' });
  return view;
}

async function submitLink() {
  await userEvent.type(screen.getByLabelText('GitHub-Link'), `${URL}{Enter}`);
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });

beforeEach(() => {
  window.location.hash = '';
  usePluginsStore.setState(initialPlugins, true);
  useVaultStore.setState({ ...initialVault, status: 'locked', init: () => () => undefined }, true);
  useSettingsStore.setState(
    { ...initialSettings, user: { ...initialSettings.user, language: 'de' }, loaded: true, init: () => () => undefined },
    true,
  );
  store.dispatch(clearNotifications());
});

describe('Installation per Link', () => {
  it('zeigt die Vorschau in Alltagssprache und installiert nach einem Klick', async () => {
    const api = mockApi();
    await openPluginsDialog();
    await submitLink();

    const dialog = await screen.findByRole('dialog', { name: 'Plugin installieren?' });
    expect(api.prepareRemote).toHaveBeenCalledWith({ kind: 'install', url: URL });
    for (const text of [/v1\.1\.0/, /Zeigt den Serverstatus/, /acme\/demo · 2\.0 KB/, /Befehle auf deinen Servern/]) {
      expect(within(dialog).getAllByText(text).length).toBeGreaterThan(0);
    }
    expect(within(dialog).queryByText('exec')).toBeNull();
    expect(within(dialog).queryByText(/Bereits installiert/)).toBeNull();
    expect(within(dialog).queryByText(/andere Quelle/)).toBeNull();
    expect(api.commitRemote).not.toHaveBeenCalled();

    await userEvent.dblClick(button('Installieren und aktivieren'));

    expect(await screen.findByText('demo 1.1.0 ist installiert und aktiviert.')).toBeTruthy();
    expect(api.commitRemote).toHaveBeenCalledTimes(1);
    expect(api.commitRemote).toHaveBeenCalledWith(TICKET);
    expect(api.cancelRemote).not.toHaveBeenCalled();
    expect(usePluginsStore.getState().plugins.map(({ name }) => name)).toEqual(['demo']);
    expect((screen.getByLabelText('GitHub-Link') as HTMLInputElement).value).toBe('');
  });

  it('sperrt waehrend des Downloads weitere Versuche und zeigt den Fortschritt', async () => {
    const api = mockApi();
    api.prepareRemote.mockReturnValue(new Promise(() => undefined));
    await openPluginsDialog();
    await submitLink();

    expect(screen.getByText('Plugin wird geladen und geprüft …')).toBeTruthy();
    expect(button('Installieren')).toHaveProperty('disabled', true);
    await act(() => usePluginsStore.getState().installFromUrl());
    expect(api.prepareRemote).toHaveBeenCalledTimes(1);
  });

  it('erklaert Fehler, behaelt den Link und fuehrt bei privaten Repos zum Token', async () => {
    const api = mockApi();
    api.prepareRemote.mockResolvedValue({ ok: false, code: 'notFoundOrPrivate' });
    await openPluginsDialog();
    await submitLink();

    expect(await screen.findByText(/Das Repo wurde nicht gefunden oder ist privat/)).toBeTruthy();
    expect((screen.getByLabelText('GitHub-Link') as HTMLInputElement).value).toBe(URL);
    await userEvent.click(button('Token einrichten'));
    // Der Bereich "Updates" ist dabei schon aufgeklappt.
    expect(await screen.findByLabelText('GitHub-Token')).toBeTruthy();
  });

  it('behandelt einen abgelehnten IPC-Aufruf als unbekannten Fehler', async () => {
    const api = mockApi();
    api.prepareRemote.mockRejectedValue(new Error('intern'));
    await openPluginsDialog();
    await submitLink();
    expect(await screen.findByText(/unerwarteter Fehler/)).toBeTruthy();
    expect(screen.queryByText(/intern/)).toBeNull();
  });

  it('verwirft das Paket beim Abbrechen und beim Entfernen der Ansicht', async () => {
    const api = mockApi();
    const view = await openPluginsDialog();
    await submitLink();
    await userEvent.click(await screen.findByRole('button', { name: 'Abbrechen' }));
    expect(api.cancelRemote).toHaveBeenCalledTimes(1);
    expect(api.cancelRemote).toHaveBeenCalledWith(TICKET);
    expect(screen.queryByRole('dialog', { name: 'Plugin installieren?' })).toBeNull();

    await userEvent.click(button('Installieren'));
    await screen.findByRole('dialog', { name: 'Plugin installieren?' });
    view.unmount();
    expect(api.cancelRemote).toHaveBeenCalledTimes(2);
    expect(api.commitRemote).not.toHaveBeenCalled();
  });

  it('verwirft ein Paket, das erst nach dem Schliessen des Dialogs fertig wird', async () => {
    const api = mockApi();
    let finish: (value: unknown) => void = () => undefined;
    api.prepareRemote.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await openPluginsDialog();
    await submitLink();
    act(() => usePluginsStore.getState().closeDialog());
    await act(async () => finish({ ok: true, value: preview() }));

    expect(api.cancelRemote).toHaveBeenCalledWith(TICKET);
    expect(usePluginsStore.getState().preview).toBeNull();
  });

  it('warnt deutlich, wenn das Plugin aus einer anderen Quelle ersetzt wuerde', async () => {
    mockApi({
      plugins: [plugin({ repo: 'original/demo' })],
      prepared: preview({ currentVersion: '1.0.0', replacesRepo: 'original/demo' }),
    });
    await openPluginsDialog();
    await submitLink();

    const dialog = await screen.findByRole('dialog', { name: 'Plugin installieren?' });
    const warning = within(dialog).getByText(/andere Quelle/);
    expect(warning.textContent).toContain('original/demo');
    expect(warning.textContent).toContain('acme/demo');
    expect(warning.textContent).toContain('Berechtigungen und Optionen werden zurückgesetzt');
    expect(warning.textContent).toContain('Daten und Secrets bleiben erhalten');
    expect(within(dialog).getByText(/Bereits installiert: v1\.0\.0/)).toBeTruthy();
  });

  it('warnt genauso deutlich, wenn die bisherige Quelle unbekannt ist', async () => {
    mockApi({
      plugins: [plugin({ repo: null })],
      prepared: preview({ currentVersion: '1.0.0', replacesUnknownSource: true }),
    });
    await openPluginsDialog();
    await submitLink();

    const dialog = await screen.findByRole('dialog', { name: 'Plugin installieren?' });
    const warning = within(dialog).getByText(/Quelle unbekannt/);
    expect(warning.textContent).toContain('acme/demo');
    expect(warning.textContent).toContain('Berechtigungen und Optionen werden zurückgesetzt');
    expect(warning.textContent).toContain('Daten und Secrets bleiben erhalten');
    expect(within(dialog).queryByText(/andere Quelle/)).toBeNull();
  });

  it('wartet bei erneutem Versuch auf den noch laufenden Download desselben Links', async () => {
    const api = mockApi();
    let finish: (value: unknown) => void = () => undefined;
    api.prepareRemote.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await openPluginsDialog();
    await submitLink();
    act(() => usePluginsStore.getState().closeDialog());
    act(() => usePluginsStore.getState().openDialog());
    await userEvent.click(button('Installieren'));
    expect(api.prepareRemote).toHaveBeenCalledTimes(1);

    await act(async () => finish({ ok: true, value: preview({ ticket: 'verworfen' }) }));
    expect(await screen.findByRole('dialog', { name: 'Plugin installieren?' })).toBeTruthy();
    expect(api.prepareRemote).toHaveBeenCalledTimes(2);
    expect(api.cancelRemote).toHaveBeenCalledWith('verworfen');
  });

  it('behaelt die Vorschau bei "busy", damit das Ticket weiter nutzbar ist', async () => {
    const api = mockApi();
    api.commitRemote.mockResolvedValueOnce({ ok: false, code: 'busy' });
    await openPluginsDialog();
    await submitLink();
    await userEvent.click(await screen.findByRole('button', { name: 'Installieren und aktivieren' }));
    expect(await screen.findByText(/läuft bereits ein Vorgang/)).toBeTruthy();

    await userEvent.click(button('Installieren und aktivieren'));
    expect(await screen.findByText(/ist installiert und aktiviert/)).toBeTruthy();
    expect(api.commitRemote).toHaveBeenCalledTimes(2);
    expect(api.cancelRemote).not.toHaveBeenCalled();
  });
});

describe('Plugin-Updates im Dialog', () => {
  it('aktualisiert ohne Rueckfrage, wenn keine Rechte hinzukommen', async () => {
    const api = mockApi({
      plugins: [plugin()],
      updates: [update()],
      prepared: preview({ currentVersion: '1.0.0', addedPermissions: [] }),
    });
    await openPluginsDialog();
    await userEvent.click(button('demo: Auf 1.1.0 aktualisieren'));

    expect(await screen.findByText('demo wurde auf 1.1.0 aktualisiert.')).toBeTruthy();
    expect(api.prepareRemote).toHaveBeenCalledWith({ kind: 'update', name: 'demo' });
    expect(api.commitRemote).toHaveBeenCalledWith(TICKET);
    expect(screen.queryByRole('button', { name: /Auf 1\.1\.0/ })).toBeNull();
  });

  it('zeigt hinzugekommene Rechte vor dem Update und nur diese', async () => {
    const api = mockApi({
      plugins: [plugin()],
      updates: [update()],
      prepared: preview({ currentVersion: '1.0.0', addedPermissions: ['exec'] }),
    });
    await openPluginsDialog();
    await userEvent.click(button('demo: Auf 1.1.0 aktualisieren'));

    const dialog = await screen.findByRole('dialog', { name: 'Update braucht neue Berechtigungen' });
    expect(within(dialog).getByText('Befehle auf deinen Servern ausführen')).toBeTruthy();
    expect(within(dialog).queryByText(/Host-Liste/)).toBeNull();
    expect(api.commitRemote).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Aktualisieren' }));
    expect(await screen.findByText('demo wurde auf 1.1.0 aktualisiert.')).toBeTruthy();
  });

  it('meldet bei der manuellen Suche Fehler und Quelle je Plugin', async () => {
    const api = mockApi({ plugins: [plugin(), plugin({ name: 'lokal', repo: null })] });
    await openPluginsDialog();
    expect(await screen.findByText('Keine Update-Quelle bekannt.')).toBeTruthy();
    await userEvent.click(button('acme/demo'));
    expect(api.open).toHaveBeenCalledWith(URL);

    api.checkUpdates.mockResolvedValue([failed('rateLimited')]);
    await userEvent.click(button('Nach Updates suchen'));
    expect(await screen.findByText(/Nicht alle Plugins konnten geprüft werden/)).toBeTruthy();
    expect(screen.getByText(/keine weiteren Anfragen/)).toBeTruthy();

    api.checkUpdates.mockResolvedValue([failed('noRelease')]);
    await userEvent.click(button('Nach Updates suchen'));
    expect(await screen.findByText('Keine neuen Versionen gefunden.')).toBeTruthy();

    api.checkUpdates.mockRejectedValue(new Error('IPC'));
    await userEvent.click(button('Nach Updates suchen'));
    expect(await screen.findByText('Die Suche ist fehlgeschlagen. Versuche es erneut.')).toBeTruthy();
  });
});

describe('Falsch benannter Plugin-Ordner', () => {
  it('nennt den Ausweg statt ein ungueltiges ZIP zu melden', async () => {
    mockApi({ plugins: [plugin()], updates: [failed('invalidPackage')] });
    await openPluginsDialog();
    expect(await screen.findByText(/benenne den Ordner im Plugin-Verzeichnis in „demo“ um/)).toBeTruthy();
    expect(screen.queryByText(/Das ZIP ist kein/)).toBeNull();
  });
});

describe('Start-Hinweis (Tresor gesperrt)', () => {
  it('bietet ein einzelnes Update direkt an und verschwindet danach', async () => {
    const api = mockApi({
      plugins: [plugin()],
      updates: [update()],
      prepared: preview({ addedPermissions: [] }),
    });
    renderApp();
    const notice = await screen.findByRole('region', { name: 'Plugin-Update verfügbar' });
    expect(within(notice).getByText('demo 1.1.0 ist verfügbar.')).toBeTruthy();

    await userEvent.click(within(notice).getByRole('button', { name: 'Aktualisieren' }));
    expect(await screen.findByText('demo wurde auf 1.1.0 aktualisiert.')).toBeTruthy();
    expect(screen.queryByRole('region')).toBeNull();
    expect(api.checkUpdates).toHaveBeenCalledTimes(1);
  });

  it('zeigt einen Fehler im Hinweis und bleibt fuer einen neuen Versuch stehen', async () => {
    const api = mockApi({ plugins: [plugin()], updates: [update()] });
    api.prepareRemote.mockResolvedValue({ ok: false, code: 'network' });
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Aktualisieren' }));
    expect(await screen.findAllByText(/GitHub ist nicht erreichbar/)).toHaveLength(1);
    expect(button('Aktualisieren')).toHaveProperty('disabled', false);
  });

  it('fragt neue Rechte auch bei gesperrtem Tresor ab', async () => {
    mockApi({ plugins: [plugin()], updates: [update()] });
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Aktualisieren' }));
    expect(await screen.findByRole('dialog', { name: 'Update braucht neue Berechtigungen' })).toBeTruthy();
  });

  it('fasst mehrere Updates zusammen und oeffnet den Plugin-Dialog', async () => {
    mockApi({
      plugins: [plugin(), plugin({ name: 'zwei' })],
      updates: [update(), update({ name: 'zwei', latest: '2.0.0' })],
    });
    renderApp();
    expect(await screen.findByText('demo 1.1.0, zwei 2.0.0')).toBeTruthy();
    await userEvent.click(button('Anzeigen'));
    expect(await screen.findByRole('dialog', { name: 'Plugins' })).toBeTruthy();
    expect(screen.queryByText('Mehrere Plugin-Updates verfügbar')).toBeNull();
  });

  it('"Später" blendet bis zum naechsten Start aus, auch nach erneutem Einhaengen', async () => {
    const api = mockApi({ plugins: [plugin()], updates: [update()] });
    const view = renderApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Später' }));
    expect(screen.queryByRole('region')).toBeNull();
    view.unmount();
    renderApp();
    expect(screen.queryByRole('region')).toBeNull();
    expect(api.checkUpdates).toHaveBeenCalledTimes(1);
  });

  it.each(['network', 'rateLimited', 'noRelease'] as const)('bleibt bei %s still', async (code) => {
    const api = mockApi({ plugins: [plugin()], updates: [failed(code)] });
    renderApp();
    await waitFor(() => expect(usePluginsStore.getState().accessNoticeOpen).toBe(true));
    expect(api.checkUpdates).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region')).toBeNull();
    expect(store.getState().notifications.items).toEqual([]);
  });

  it.each(['tokenRejected', 'notFoundOrPrivate'] as const)('weist bei %s einmal auf den Token hin', async (code) => {
    mockApi({
      plugins: [plugin(), plugin({ name: 'zwei' })],
      updates: [failed(code), failed(code, { name: 'zwei' })],
    });
    renderApp();
    const notice = await screen.findByRole('region', { name: 'Plugin-Updates nicht prüfbar' });
    expect(within(notice).getByText(/Betroffen: demo, zwei/)).toBeTruthy();
    await userEvent.click(within(notice).getByRole('button', { name: 'Token einrichten' }));
    expect(await screen.findByLabelText('GitHub-Token')).toBeTruthy();
  });

  it('prueft in Session-Fenstern nicht', async () => {
    const api = mockApi({ plugins: [plugin()], updates: [update()] });
    window.location.hash = '#/sftp/h1';
    renderApp();
    expect(screen.getByText('SFTP-Fenster')).toBeTruthy();
    expect(api.checkUpdates).not.toHaveBeenCalled();
  });

  it('wird von SFTP-Fortschritt und Toasts nicht verdraengt', async () => {
    mockApi({ plugins: [plugin()], updates: [update()] });
    renderApp();
    await screen.findByRole('region', { name: 'Plugin-Update verfügbar' });
    act(() => {
      for (let i = 0; i < 8; i += 1) {
        store.dispatch(addNotification({ id: `n${i}`, type: 'info', title: `Toast ${i}` }));
      }
      const transfers: Record<string, TransferInfo> = {};
      store.dispatch(syncSftpProgress({ transfers, aggregate: { id: 'sftp', type: 'progress', title: 'Upload' } }));
    });
    expect(screen.getByText('Upload')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Plugin-Update verfügbar' })).toBeTruthy();
  });
});

describe('Token-Einstellung', () => {
  const SECRET = 'github_pat_geheim';

  it('speichert, leert das Feld und zeigt den Wert nirgends an', async () => {
    const api = mockApi();
    const { container } = render(<PluginTokenSection />);
    expect(await screen.findByText('Nicht hinterlegt')).toBeTruthy();
    const input = screen.getByLabelText('GitHub-Token') as HTMLInputElement;
    expect(input.type).toBe('password');

    await userEvent.type(input, `${SECRET}{Enter}`);
    expect(await screen.findByText('Token verschlüsselt gespeichert.')).toBeTruthy();
    expect(api.setToken).toHaveBeenCalledWith(SECRET);
    expect(screen.getByText('Hinterlegt')).toBeTruthy();
    expect((screen.getByLabelText('Neuer GitHub-Token') as HTMLInputElement).value).toBe('');
    expect(container.innerHTML).not.toContain(SECRET);
    expect(JSON.stringify(usePluginsStore.getState())).not.toContain(SECRET);
  });

  it('nennt Plugins, die der neue Token nicht erreicht', async () => {
    mockApi({ plugins: [plugin()], updates: [failed('tokenRejected')] });
    render(<PluginTokenSection />);
    await userEvent.type(screen.getByLabelText('GitHub-Token'), `${SECRET}{Enter}`);
    expect(await screen.findByText(/weiterhin kein Zugriff auf: demo/)).toBeTruthy();
  });

  it.each([
    ['keystoreUnavailable', /nicht sicher gespeichert/],
    ['tokenRejected', /kein gültiger Token/],
  ] as const)('erklaert %s beim Speichern', async (code, message) => {
    const api = mockApi();
    api.setToken.mockResolvedValue({ ok: false, code });
    render(<PluginTokenSection />);
    await userEvent.type(screen.getByLabelText('GitHub-Token'), `${SECRET}{Enter}`);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText('Nicht hinterlegt')).toBeTruthy();
    expect((screen.getByLabelText('GitHub-Token') as HTMLInputElement).value).toBe('');
  });

  it('loescht den Token', async () => {
    const api = mockApi();
    api.tokenStatus.mockResolvedValue({ configured: true });
    render(<PluginTokenSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Token löschen' }));
    expect(await screen.findByText('Nicht hinterlegt')).toBeTruthy();
    expect(api.clearToken).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Token löschen' })).toBeNull();
  });
});
