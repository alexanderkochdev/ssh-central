// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { VaultEntrySummary } from '@ssh-central/ipc-contracts';
import { KeyEditDialog } from '../src/features/vault/KeyEditDialog.js';

const keyEntry: VaultEntrySummary = {
  id: 'key-1',
  title: 'Deploy Key',
  notes: 'vorhandener Kommentar',
  hasKeyData: true,
  hasPassphrase: false,
  publicKey: 'ssh-ed25519 AAAA test',
  fingerprint: 'SHA256:abc',
  keyType: 'ed25519',
};

beforeEach(() => {
  (window as unknown as Record<string, unknown>).api = {
    vault: {
      keys: {
        update: vi.fn().mockResolvedValue({}),
      },
    },
  };
});

describe('KeyEditDialog', () => {
  it('rendert kein Kommentar-/Notizenfeld', () => {
    render(<KeyEditDialog open entry={keyEntry} onClose={() => undefined} onSaved={() => undefined} />);

    expect(screen.queryByLabelText(/kommentar|notizen|comment|notes/i)).toBeNull();
    expect(screen.queryByDisplayValue('vorhandener Kommentar')).toBeNull();
  });

  it('speichert ohne notes-Feld, damit ein vorhandener Kommentar erhalten bleibt', async () => {
    const onSaved = vi.fn();
    render(<KeyEditDialog open entry={keyEntry} onClose={() => undefined} onSaved={onSaved} />);

    fireEvent.change(screen.getByLabelText('Titel'), { target: { value: '  Neuer Name  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    const update = (window as unknown as { api: { vault: { keys: { update: ReturnType<typeof vi.fn> } } } }).api.vault
      .keys.update;
    await waitFor(() => expect(update).toHaveBeenCalledWith({ id: 'key-1', title: 'Neuer Name' }));
    expect('notes' in update.mock.calls[0]![0]).toBe(false);
    expect(onSaved).toHaveBeenCalled();
  });
});
