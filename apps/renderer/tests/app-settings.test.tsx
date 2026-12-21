// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { UpdateCheckResult } from '@ssh-central/ipc-contracts';
import { isDevelopChannel, parseUpdateChannel, shouldCheckForUpdate } from '../src/components/settings/app-settings.js';
import { AppSettingsDialog } from '../src/components/settings/AppSettingsDialog.js';
import { useSettingsStore } from '../src/store/settings-store.js';

const initialUser = useSettingsStore.getState().user;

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

/** Verdrahtet die vom Dialog benutzten window.api-Bereiche (Version, Settings, Update). */
function mockApi(patch: { checkNow?: ReturnType<typeof vi.fn>; version?: string } = {}) {
  const checkNow = patch.checkNow ?? vi.fn().mockResolvedValue(makeResult());
  const api = {
    app: { getVersion: vi.fn().mockResolvedValue(patch.version ?? '1.3.0') },
    settings: {
      setUser: vi.fn(async (values: Record<string, unknown>) => ({
        ...useSettingsStore.getState().user,
        ...values,
      })),
    },
    update: {
      checkNow,
      open: vi.fn(),
      download: vi.fn(),
      install: vi.fn(),
      onState: vi.fn(() => () => undefined),
    },
  };
  (window as unknown as Record<string, unknown>).api = api;
  return { api, checkNow };
}

/** Oeffnet das Select und waehlt die Option mit dem sichtbaren Label. */
function selectChannel(optionLabel: string): void {
  fireEvent.mouseDown(screen.getByRole('combobox'));
  fireEvent.click(screen.getByRole('option', { name: optionLabel }));
}

beforeEach(() => {
  useSettingsStore.setState({ user: { ...initialUser, language: 'de', updateChannel: 'stable' } }, false);
});

describe('Update-Kanal Logik', () => {
  it('normalisiert ungueltige Kanaele auf stable', () => {
    expect(parseUpdateChannel('dev')).toBe('dev');
    expect(parseUpdateChannel('stable')).toBe('stable');
    expect(parseUpdateChannel('nightly')).toBe('stable');
    expect(parseUpdateChannel(undefined)).toBe('stable');
    expect(parseUpdateChannel(null)).toBe('stable');
  });

  it('zeigt die Develop-Warnung nur bei dev', () => {
    expect(isDevelopChannel('dev')).toBe(true);
    expect(isDevelopChannel('stable')).toBe(false);
  });

  it('prueft nur bei tatsaechlich geaendertem Kanal', () => {
    expect(shouldCheckForUpdate('stable', 'dev')).toBe(true);
    expect(shouldCheckForUpdate('dev', 'stable')).toBe(true);
    expect(shouldCheckForUpdate('stable', 'stable')).toBe(false);
    expect(shouldCheckForUpdate('dev', 'dev')).toBe(false);
  });
});

describe('AppSettingsDialog', () => {
  it('zeigt die installierte Version aus dem Main-Process', async () => {
    mockApi({ version: '1.3.9' });
    render(<AppSettingsDialog open onClose={vi.fn()} />);

    expect(await screen.findByText('1.3.9')).toBeTruthy();
    expect(screen.getByText('Installierte Version')).toBeTruthy();
  });

  it('zeigt die Develop-Warnung erst nach Auswahl von Develop', async () => {
    mockApi();
    render(<AppSettingsDialog open onClose={vi.fn()} />);
    await screen.findByText('1.3.0');

    // Standard ist Stable -> keine Warnung.
    expect(screen.queryByRole('alert')).toBeNull();

    selectChannel('Develop');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Develop-Versionen sind Vorabversionen');

    // Zurueck auf Stable -> Warnung verschwindet wieder.
    selectChannel('Stable');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('zeigt den effektiven Kanal eines Dev-Builds (ohne gespeicherte Wahl) inkl. Develop-Warnung', async () => {
    // Der Main-Process spiegelt den effektiven Kanal: Dev-Build ohne gespeicherte Einstellung -> dev.
    mockApi({ version: '1.6.1-dev.80' });
    useSettingsStore.setState({ user: { ...initialUser, language: 'de', updateChannel: 'dev' } }, false);
    render(<AppSettingsDialog open onClose={vi.fn()} />);

    await screen.findByText('1.6.1-dev.80');
    expect(screen.getByRole('combobox').textContent).toContain('Develop');
    expect(screen.getByRole('alert').textContent).toContain('Develop-Versionen sind Vorabversionen');
  });

  it('loest beim Speichern mit geaendertem Kanal genau einen Update-Check aus', async () => {
    const { api, checkNow } = mockApi();
    const onClose = vi.fn();
    render(<AppSettingsDialog open onClose={onClose} />);

    selectChannel('Develop');
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(checkNow).toHaveBeenCalledTimes(1));
    expect(api.settings.setUser).toHaveBeenCalledWith({ updateChannel: 'dev' });
    expect(onClose).toHaveBeenCalledTimes(1);
    // Ergebnis des Checks erscheint im bestehenden UpdateDialog.
    expect(await screen.findByText(/Eine neue Version 1.4.0-dev.4/)).toBeTruthy();
  });

  it('loest ohne Kanal-Aenderung keinen Update-Check aus', async () => {
    const { api, checkNow } = mockApi();
    const onClose = vi.fn();
    render(<AppSettingsDialog open onClose={onClose} />);
    await screen.findByText('1.3.0');

    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(checkNow).not.toHaveBeenCalled();
    expect(api.settings.setUser).toHaveBeenCalledWith({ updateChannel: 'stable' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('bleibt bei einem Fehler des Update-Checks still', async () => {
    const checkNow = vi.fn().mockRejectedValue(new Error('offline'));
    const onClose = vi.fn();
    mockApi({ checkNow });
    render(<AppSettingsDialog open onClose={onClose} />);

    selectChannel('Develop');
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(checkNow).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Update verfügbar')).toBeNull();
  });
});
