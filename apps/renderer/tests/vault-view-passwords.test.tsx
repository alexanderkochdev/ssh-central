// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import type { VaultEntrySummary } from '@ssh-central/ipc-contracts';
import notificationsReducer from '../src/store/notificationsSlice.js';
import { useSettingsStore } from '../src/store/settings-store.js';
import { clipboardGuard } from '../src/lib/clipboard-guard.js';
import { VaultView } from '../src/features/vault/VaultView.js';

vi.mock('react-virtuoso', () => ({
  Virtuoso: ({ data, itemContent }: { data: unknown[]; itemContent: (index: number, item: unknown) => ReactNode }) => (
    <div>
      {data.map((item, index) => (
        <div key={index}>{itemContent(index, item)}</div>
      ))}
    </div>
  ),
}));

const PASSWORD = 'S3cret!PW';

const passwordEntry: VaultEntrySummary = {
  id: 'pw-1',
  title: 'GitHub',
  userName: 'octocat',
  hasKeyData: false,
};

interface MockApi {
  vault: {
    entries: {
      list: ReturnType<typeof vi.fn>;
      remove: ReturnType<typeof vi.fn>;
      get: ReturnType<typeof vi.fn>;
    };
    keys: {
      copyPrivate: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };
  clipboard: {
    write: ReturnType<typeof vi.fn>;
    read: ReturnType<typeof vi.fn>;
  };
}

let api: MockApi;
let clipboardText = '';
const initialVaultSettings = useSettingsStore.getState().vault;

function createStore() {
  return configureStore({ reducer: { notifications: notificationsReducer } });
}

async function flushPromises(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('VaultView (Passwort-Copy-Button)', () => {
  beforeEach(() => {
    clipboardText = '';
    api = {
      vault: {
        entries: {
          list: vi.fn().mockResolvedValue([passwordEntry]),
          remove: vi.fn().mockResolvedValue(undefined),
          get: vi.fn().mockResolvedValue(PASSWORD),
        },
        keys: {
          copyPrivate: vi.fn().mockResolvedValue(undefined),
          update: vi.fn().mockResolvedValue({}),
        },
      },
      clipboard: {
        write: vi.fn(async (text: string) => {
          clipboardText = text;
        }),
        read: vi.fn(async () => clipboardText),
      },
    };
    (window as unknown as Record<string, unknown>).api = api;
    useSettingsStore.setState({ vault: { ...initialVaultSettings, clipboardClearSeconds: 10 } });
  });

  afterEach(() => {
    clipboardGuard.dispose();
    vi.useRealTimers();
    // In act, weil die noch gemountete VaultView auf die Settings-Aenderung reagiert.
    act(() => {
      useSettingsStore.setState({ vault: initialVaultSettings });
    });
  });

  it('kopiert das Passwort ueber den Clipboard-Guard, zeigt Feedback und leert automatisch', async () => {
    const store = createStore();
    render(
      <Provider store={store}>
        <VaultView />
      </Provider>,
    );

    await screen.findByText('GitHub');
    expect(document.body.textContent).not.toContain(PASSWORD);

    fireEvent.click(screen.getByTitle('Passwort kopieren'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Passwort in die Zwischenablage kopieren?')).toBeTruthy();

    // Ab hier fake Timer, damit der Guard-Timer deterministisch ablaeuft.
    vi.useFakeTimers();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kopieren' }));
    await flushPromises();

    expect(api.vault.entries.get).toHaveBeenCalledWith({ id: 'pw-1' });
    expect(api.clipboard.write).toHaveBeenCalledWith(PASSWORD);
    expect(clipboardText).toBe(PASSWORD);

    const [notification] = store.getState().notifications.items;
    expect(notification?.type).toBe('success');
    expect(notification?.title).toBe('In die Zwischenablage kopiert – wird nach 10 s geleert.');
    expect(document.body.innerHTML).not.toContain(PASSWORD);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await flushPromises();

    expect(api.clipboard.read).toHaveBeenCalled();
    expect(api.clipboard.write).toHaveBeenLastCalledWith('');
    expect(clipboardText).toBe('');
  });

  it('meldet einen Fehler und kopiert nichts, wenn kein Passwort vorhanden ist', async () => {
    api.vault.entries.get = vi.fn().mockResolvedValue(undefined);
    const store = createStore();
    render(
      <Provider store={store}>
        <VaultView />
      </Provider>,
    );

    await screen.findByText('GitHub');
    fireEvent.click(screen.getByTitle('Passwort kopieren'));
    const dialog = await screen.findByRole('dialog');

    // Fake-Timer, damit der Auto-Dismiss-Timer der Notification keinen echten Timer hinterlaesst.
    vi.useFakeTimers();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kopieren' }));
    await flushPromises();

    expect(api.vault.entries.get).toHaveBeenCalledWith({ id: 'pw-1' });
    expect(api.clipboard.write).not.toHaveBeenCalled();
    const [notification] = store.getState().notifications.items;
    expect(notification?.type).toBe('error');
    expect(notification?.title).toBe('Kopieren fehlgeschlagen');
    expect(notification?.message).toBe('Kein Passwort vorhanden.');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(document.body.textContent).not.toContain(PASSWORD);
  });

  it('leert die Zwischenablage nicht, wenn die Frist in den Settings auf 0 steht', async () => {
    useSettingsStore.setState({ vault: { ...initialVaultSettings, clipboardClearSeconds: 0 } });
    const store = createStore();
    render(
      <Provider store={store}>
        <VaultView />
      </Provider>,
    );

    await screen.findByText('GitHub');
    fireEvent.click(screen.getByTitle('Passwort kopieren'));
    const dialog = await screen.findByRole('dialog');

    vi.useFakeTimers();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kopieren' }));
    await flushPromises();

    expect(clipboardText).toBe(PASSWORD);
    const [notification] = store.getState().notifications.items;
    expect(notification?.title).toBe('In die Zwischenablage kopiert – wird NICHT automatisch geleert.');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await flushPromises();

    expect(api.clipboard.read).not.toHaveBeenCalled();
    expect(clipboardText).toBe(PASSWORD);
    expect(document.body.textContent).not.toContain(PASSWORD);
  });

  function renderView() {
    const store = createStore();
    render(
      <Provider store={store}>
        <VaultView />
      </Provider>,
    );
    return store;
  }

  it('zeigt Benutzername-Kopieren (Copy-Icon) direkt vor Passwort-Kopieren (Schluessel-Icon)', async () => {
    renderView();
    await screen.findByText('GitHub');

    const userNameButton = screen.getByRole('button', { name: 'Benutzername kopieren' });
    const passwordButton = screen.getByRole('button', { name: 'Passwort kopieren' });

    expect(userNameButton.getAttribute('title')).toBe('Benutzername kopieren');
    expect(passwordButton.getAttribute('title')).toBe('Passwort kopieren');
    expect(within(userNameButton).getByTestId('ContentCopyIcon')).toBeTruthy();
    expect(within(passwordButton).getByTestId('KeyIcon')).toBeTruthy();
    expect(userNameButton.nextElementSibling).toBe(passwordButton);
  });

  it('kopiert den Benutzernamen ohne Bestaetigung, ohne Passwortabfrage und ohne Auto-Clear', async () => {
    const store = renderView();
    await screen.findByText('GitHub');

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Benutzername kopieren' }));
    await flushPromises();

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.vault.entries.get).not.toHaveBeenCalled();
    expect(api.clipboard.write).toHaveBeenCalledExactlyOnceWith('octocat');
    const [notification] = store.getState().notifications.items;
    expect(notification?.type).toBe('success');
    expect(notification?.title).toBe('Benutzername in die Zwischenablage kopiert.');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(clipboardText).toBe('octocat');
  });

  it('deaktiviert Benutzername-Kopieren ohne Benutzernamen und schreibt nichts in die Zwischenablage', async () => {
    api.vault.entries.list = vi.fn().mockResolvedValue([{ ...passwordEntry, userName: '' }]);
    renderView();
    await screen.findByText('GitHub');

    const userNameButton = screen.getByRole('button', { name: 'Benutzername kopieren' }) as HTMLButtonElement;
    expect(userNameButton.disabled).toBe(true);
    fireEvent.click(userNameButton);
    await flushPromises();

    expect(api.clipboard.write).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Passwort kopieren' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
