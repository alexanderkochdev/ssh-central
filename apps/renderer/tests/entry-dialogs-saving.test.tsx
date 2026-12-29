// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PasswordEntryDialog } from '../src/features/vault/PasswordEntryDialog.js';
import { KeyGenerateDialog } from '../src/features/vault/KeyGenerateDialog.js';
import { KeyImportDialog } from '../src/features/vault/KeyImportDialog.js';

/** Speichern dauert rund eine halbe Sekunde: ein Doppelklick darf keinen zweiten Eintrag anlegen. */
describe('Eintrags-Dialoge waehrend des Speicherns', () => {
  const pending = () => vi.fn().mockReturnValue(new Promise(() => undefined));
  const create = pending();
  const generate = pending();
  const importKey = pending();
  const props = { open: true, onClose: vi.fn(), onSaved: vi.fn() };

  beforeEach(() => {
    (window as unknown as Record<string, unknown>).api = {
      vault: { entries: { create }, keys: { generate, import: importKey } },
    };
  });

  async function clickTwice(name: string, call: ReturnType<typeof vi.fn>): Promise<void> {
    const button = screen.getByRole('button', { name }) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(button.disabled).toBe(true));
    fireEvent.click(button);
    expect(call).toHaveBeenCalledTimes(1);
  }

  it('Passwort anlegen', async () => {
    render(<PasswordEntryDialog {...props} entry={null} />);
    fireEvent.change(screen.getByLabelText(/Titel/), { target: { value: 'Server' } });
    fireEvent.change(screen.getByLabelText('Passwort'), { target: { value: 'geheim' } });
    await clickTwice('Speichern', create);
  });

  it('Key generieren', async () => {
    render(<KeyGenerateDialog {...props} />);
    await clickTwice('Generieren', generate);
  });

  it('Key importieren', async () => {
    render(<KeyImportDialog {...props} />);
    fireEvent.change(screen.getByLabelText(/Privater Key/), { target: { value: 'KEY' } });
    await clickTwice('Importieren', importKey);
  });
});
