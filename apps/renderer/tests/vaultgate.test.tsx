// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { useVaultStore } from '../src/store/vault-store.js';
import { VaultGate } from '../src/features/vault/VaultGate.js';

const initialVault = useVaultStore.getState();

beforeEach(() => {
  useVaultStore.setState(initialVault, true);
});

function mockApi() {
  (window as unknown as Record<string, unknown>).api = {
    vault: {
      status: vi.fn().mockResolvedValue({ status: 'locked', exists: true, fileName: 'main.kdbx' }),
      list: vi.fn().mockResolvedValue([{ name: 'main', exists: true, active: true }]),
      unlock: vi.fn().mockResolvedValue(undefined),
    },
  };
}

describe('VaultGate (Login-Flow)', () => {
  it('zeigt nach dem Check den Entsperr-Dialog', async () => {
    mockApi();
    render(<VaultGate />);

    // Status ist zunaechst 'checking' -> Spinner, danach Entsperr-Formular.
    const input = await screen.findByLabelText(/passwort|password/i);
    expect(input).toBeTruthy();
  });

  it('entsperrt den Tresor mit dem eingegebenen Passwort', async () => {
    mockApi();
    render(<VaultGate />);

    const input = (await screen.findByLabelText(/passwort|password/i)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'pw-1234567890' } });

    const button = screen.getByRole('button', { name: /entsperren|unlock/i });
    fireEvent.click(button);

    const api = (window as unknown as { api: { vault: { unlock: ReturnType<typeof vi.fn> } } }).api;
    await waitFor(() => expect(api.vault.unlock).toHaveBeenCalledWith({ masterPassword: 'pw-1234567890' }));
  });

  it('zeigt einen Fehler, wenn der Unlock fehlschlaegt', async () => {
    mockApi();
    const api = (window as unknown as { api: { vault: { unlock: ReturnType<typeof vi.fn> } } }).api;
    api.vault.unlock.mockRejectedValue(new Error('falsches Passwort'));

    render(<VaultGate />);
    const input = (await screen.findByLabelText(/passwort|password/i)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'falsch' } });
    fireEvent.click(screen.getByRole('button', { name: /entsperren|unlock/i }));

    await screen.findByText('falsches Passwort');
  });

  it('hat keinen Info-Button fuer ein separates Einstellungsfenster mehr', async () => {
    mockApi();
    render(<VaultGate />);
    await screen.findByLabelText(/passwort|password/i);

    // Das fruehere Fenster "Einstellungen" ist entfernt; nur die Benutzer-Einstellungen bleiben.
    expect(screen.queryByRole('button', { name: 'Einstellungen' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Benutzer-Einstellungen' })).toHaveLength(1);
  });

  it('waehrend des Entsperrens: Fortschritt sichtbar, kein zweiter Aufruf', async () => {
    mockApi();
    const api = (window as unknown as { api: { vault: { unlock: ReturnType<typeof vi.fn> } } }).api;
    api.vault.unlock.mockReturnValue(new Promise(() => undefined));
    render(<VaultGate />);
    const input = (await screen.findByLabelText(/passwort|password/i)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'pw-1234567890' } });
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByRole('progressbar')).toBeTruthy();
    fireEvent.submit(input.closest('form')!);
    expect(api.vault.unlock).toHaveBeenCalledTimes(1);
  });

  it('neue Datenbank: waehrend des Anlegens ist der Button gesperrt', async () => {
    mockApi();
    const create = vi.fn().mockReturnValue(new Promise(() => undefined));
    (window as unknown as { api: { vault: Record<string, unknown> } }).api.vault.create = create;
    render(<VaultGate />);
    await screen.findByLabelText(/passwort|password/i);
    fireEvent.click(screen.getByRole('button', { name: /neue datenbank|new database/i }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText(/datenbank-name|database name/i), { target: { value: 'zweite' } });
    const passwords = dialog.getAllByLabelText(/passwort|password/i);
    passwords.forEach((field) => fireEvent.change(field, { target: { value: 'pw-1234567890' } }));
    const button = dialog.getByRole('button', { name: /erstellen|create/i }) as HTMLButtonElement;
    fireEvent.click(button);
    expect(await dialog.findByRole('progressbar')).toBeTruthy();
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
