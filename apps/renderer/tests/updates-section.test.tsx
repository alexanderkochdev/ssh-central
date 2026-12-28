// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { UpdateCheckResult } from '@ssh-central/ipc-contracts';
import { UserSettingsDialog } from '../src/features/settings/UserSettingsDialog.js';
import { VaultGate } from '../src/features/vault/VaultGate.js';
import { useSettingsStore } from '../src/store/settings-store.js';
import { useVaultStore } from '../src/store/vault-store.js';

const initialUser = useSettingsStore.getState().user;
const initialVaultStore = useVaultStore.getState();

function makeResult(patch: Partial<UpdateCheckResult> = {}): UpdateCheckResult {
  return {
    current: '1.3.0',
    latest: '1.4.0-dev.4',
    available: true,
    url: 'https://github.com/alexanderkochdev/ssh-central/releases/tag/v1.4.0-dev.4',
    canAutoUpdate: true,
    ...patch,
  };
}

/** Verdrahtet die von den User-Settings (Bereich Updates) benutzten window.api-Bereiche. */
function mockApi(patch: { checkNow?: ReturnType<typeof vi.fn>; version?: string } = {}) {
  const checkNow = patch.checkNow ?? vi.fn().mockResolvedValue(makeResult());
  const api = {
    app: { getVersion: vi.fn().mockResolvedValue(patch.version ?? '1.3.0') },
    settings: {
      setUser: vi.fn(async (values: Record<string, unknown>) => ({
        ...useSettingsStore.getState().user,
        ...values,
      })),
      setVault: vi.fn(),
      getUser: vi.fn(),
      getVault: vi.fn(),
      onChanged: vi.fn(() => () => undefined),
    },
    update: {
      checkNow,
      open: vi.fn(),
      download: vi.fn(),
      install: vi.fn(),
      onState: vi.fn(() => () => undefined),
    },
    vault: {
      status: vi.fn().mockResolvedValue({ status: 'locked', exists: true, fileName: 'main.kdbx' }),
      list: vi.fn().mockResolvedValue([{ name: 'main', exists: true, active: true }]),
      unlock: vi.fn().mockResolvedValue(undefined),
    },
  };
  (window as unknown as Record<string, unknown>).api = api;
  return { api, checkNow };
}

function openUpdatesSection(): void {
  fireEvent.click(screen.getByText('Updates'));
}

function selectChannel(optionLabel: string): void {
  fireEvent.mouseDown(screen.getByRole('combobox'));
  fireEvent.click(screen.getByRole('option', { name: optionLabel }));
}

beforeEach(() => {
  useSettingsStore.setState({ user: { ...initialUser, language: 'de', updateChannel: 'stable' } }, false);
  useVaultStore.setState(initialVaultStore, true);
});

describe('UserSettingsDialog - Bereich Updates', () => {
  it('rendert den ausklappbaren Bereich mit installierter Version und Kanal-Auswahl', async () => {
    mockApi({ version: '1.3.9' });
    render(<UserSettingsDialog open onClose={vi.fn()} />);

    // Standard: zugeklappt.
    expect(screen.getByText('Updates')).toBeTruthy();
    expect(screen.queryByText('Installierte Version')).toBeNull();

    openUpdatesSection();

    expect(await screen.findByText('1.3.9')).toBeTruthy();
    expect(screen.getByText('Installierte Version')).toBeTruthy();
    expect(screen.getByRole('combobox').textContent).toContain('Stable');
  });

  it('zeigt die Develop-Warnung abhaengig von der Auswahl und speichert erst per Button', async () => {
    const { api, checkNow } = mockApi();
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();
    await screen.findByText('1.3.0');

    expect(screen.queryByRole('alert')).toBeNull();
    selectChannel('Develop');

    expect(screen.getByRole('alert').textContent).toContain('Develop-Versionen sind Vorabversionen');
    // Auswahl allein persistiert noch nicht.
    expect(api.settings.setUser).not.toHaveBeenCalled();
    expect(checkNow).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(checkNow).toHaveBeenCalledTimes(1));
    expect(api.settings.setUser).toHaveBeenCalledWith({ updateChannel: 'dev' });
    // Ergebnis des Checks erscheint im bestehenden UpdateDialog.
    expect(await screen.findByText(/Eine neue Version 1.4.0-dev.4/)).toBeTruthy();
  });

  it('zeigt den vom Main gespiegelten effektiven Kanal eines Dev-Builds inkl. Warnung', async () => {
    mockApi({ version: '1.6.1-dev.80' });
    useSettingsStore.setState({ user: { ...initialUser, language: 'de', updateChannel: 'dev' } }, false);
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();

    await screen.findByText('1.6.1-dev.80');
    expect(screen.getByRole('combobox').textContent).toContain('Develop');
    expect(screen.getByRole('alert').textContent).toContain('Develop-Versionen sind Vorabversionen');
  });

  it('loest ohne Kanal-Aenderung keinen Update-Check aus', async () => {
    const { api, checkNow } = mockApi();
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();
    await screen.findByText('1.3.0');

    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(api.settings.setUser).toHaveBeenCalledWith({ updateChannel: 'stable' }));
    expect(checkNow).not.toHaveBeenCalled();
  });

  it('bleibt bei einem Fehler des Update-Checks still', async () => {
    const checkNow = vi.fn().mockRejectedValue(new Error('offline'));
    mockApi({ checkNow });
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();

    selectChannel('Develop');
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(checkNow).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Update verfügbar')).toBeNull();
  });

  it('manuelle Pruefung: Update verfuegbar oeffnet den bestehenden UpdateDialog', async () => {
    const { checkNow } = mockApi();
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();
    await screen.findByText('1.3.0');

    fireEvent.click(screen.getByRole('button', { name: 'Nach Updates suchen' }));

    await waitFor(() => expect(checkNow).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Eine neue Version 1.4.0-dev.4/)).toBeTruthy();
    expect(screen.queryByText('Du bist auf dem neuesten Stand.')).toBeNull();
  });

  it('manuelle Pruefung: meldet, wenn die App aktuell ist', async () => {
    const checkNow = vi.fn().mockResolvedValue(makeResult({ available: false, latest: '1.3.0' }));
    mockApi({ checkNow });
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();
    await screen.findByText('1.3.0');

    fireEvent.click(screen.getByRole('button', { name: 'Nach Updates suchen' }));

    expect(await screen.findByText('Du bist auf dem neuesten Stand.')).toBeTruthy();
    expect(screen.queryByText('Update verfügbar')).toBeNull();
  });

  it('manuelle Pruefung: zeigt eine verstaendliche Fehlermeldung', async () => {
    const checkNow = vi.fn().mockRejectedValue(new Error('offline'));
    mockApi({ checkNow });
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();
    await screen.findByText('1.3.0');

    fireEvent.click(screen.getByRole('button', { name: 'Nach Updates suchen' }));

    expect(await screen.findByText(/Updates konnten nicht geprüft werden/)).toBeTruthy();
  });

  it('bietet nach dem Wechsel auf Stable die letzte Stable-Version an', async () => {
    const checkNow = vi
      .fn()
      .mockResolvedValue(makeResult({ current: '1.7.1-dev.143', latest: '1.7.0', isStableSwitch: true }));
    mockApi({ checkNow, version: '1.7.1-dev.143' });
    useSettingsStore.setState({ user: { ...initialUser, language: 'de', updateChannel: 'dev' } }, false);
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();
    await screen.findByText('1.7.1-dev.143');
    selectChannel('Stable');

    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(await screen.findByText('Zur Stable-Version wechseln')).toBeTruthy();
    expect(screen.getByText(/Develop-Version 1\.7\.1-dev\.143.*Stable-Version 1\.7\.0/)).toBeTruthy();
  });

  it('manuelle Pruefung: meldet einen still fehlgeschlagenen Check (latest = null) als Fehler', async () => {
    const checkNow = vi.fn().mockResolvedValue(makeResult({ available: false, latest: null }));
    mockApi({ checkNow });
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();
    await screen.findByText('1.3.0');

    fireEvent.click(screen.getByRole('button', { name: 'Nach Updates suchen' }));

    expect(await screen.findByText(/Updates konnten nicht geprüft werden/)).toBeTruthy();
  });

  it('manuelle Pruefung: uebernimmt den gewaehlten Kanal vor der Suche', async () => {
    const { api, checkNow } = mockApi();
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();
    await screen.findByText('1.3.0');
    selectChannel('Develop');

    fireEvent.click(screen.getByRole('button', { name: 'Nach Updates suchen' }));

    await waitFor(() => expect(checkNow).toHaveBeenCalledTimes(1));
    expect(api.settings.setUser).toHaveBeenCalledWith({ updateChannel: 'dev' });
    expect(api.settings.setUser.mock.invocationCallOrder[0]).toBeLessThan(checkNow.mock.invocationCallOrder[0]!);
  });

  it('manuelle Pruefung: Button ist waehrend der Pruefung gesperrt und parallele Pruefungen sind ausgeschlossen', async () => {
    let resolveCheck: ((result: UpdateCheckResult) => void) | undefined;
    const checkNow = vi.fn(
      () =>
        new Promise<UpdateCheckResult>((resolve) => {
          resolveCheck = resolve;
        }),
    );
    mockApi({ checkNow });
    render(<UserSettingsDialog open onClose={vi.fn()} />);
    openUpdatesSection();
    await screen.findByText('1.3.0');

    const button = screen.getByRole('button', { name: 'Nach Updates suchen' }) as HTMLButtonElement;
    fireEvent.click(button);

    await waitFor(() => expect(button.disabled).toBe(true));
    fireEvent.click(button);
    expect(checkNow).toHaveBeenCalledTimes(1);

    resolveCheck?.(makeResult({ available: false, latest: '1.3.0' }));
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(await screen.findByText('Du bist auf dem neuesten Stand.')).toBeTruthy();
    expect(checkNow).toHaveBeenCalledTimes(1);
  });

  it('ist auch bei gesperrtem Vault ueber den Login-Screen erreichbar', async () => {
    mockApi({ version: '1.3.9' });
    useVaultStore.setState({ ...initialVaultStore, status: 'locked' }, false);
    render(<VaultGate />);

    // Warten bis der Entsperr-Dialog steht; der Vault ist weiterhin gesperrt.
    await screen.findByLabelText(/passwort|password/i);
    const settingsButtons = screen.getAllByRole('button', { name: 'Benutzer-Einstellungen' });
    fireEvent.click(settingsButtons[0]!);

    openUpdatesSection();
    expect(await screen.findByText('1.3.9')).toBeTruthy();
    expect(screen.getByRole('combobox').textContent).toContain('Stable');
    expect(screen.getByRole('button', { name: 'Nach Updates suchen' })).toBeTruthy();
  });
});
