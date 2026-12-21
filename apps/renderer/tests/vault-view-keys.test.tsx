// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import type { VaultEntrySummary } from '@ssh-central/ipc-contracts';
import notificationsReducer from '../src/store/notificationsSlice.js';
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

const keyEntry: VaultEntrySummary = {
  id: 'key-1',
  title: 'Deploy Key',
  hasKeyData: true,
  hasPassphrase: false,
  publicKey: 'ssh-ed25519 AAAA test',
  fingerprint: 'SHA256:abc',
  keyType: 'ssh-ed25519',
};

function createStore() {
  return configureStore({ reducer: { notifications: notificationsReducer } });
}

describe('VaultView (SSH-Key-Ansicht)', () => {
  beforeEach(() => {
    (window as unknown as Record<string, unknown>).api = {
      vault: {
        entries: {
          list: vi.fn().mockResolvedValue([keyEntry]),
          remove: vi.fn().mockResolvedValue(undefined),
          get: vi.fn().mockResolvedValue(undefined),
        },
        keys: {
          copyPrivate: vi.fn().mockResolvedValue(undefined),
          update: vi.fn().mockResolvedValue({}),
        },
      },
      clipboard: { write: vi.fn().mockResolvedValue(undefined) },
    };
  });

  it('zeigt in der Key-Ansicht kein Key-Typ-Label mehr', async () => {
    render(
      <Provider store={createStore()}>
        <VaultView />
      </Provider>,
    );

    fireEvent.click(await screen.findByRole('tab', { name: /SSH-Keys/ }));

    await waitFor(() => expect(screen.getByText('Deploy Key')).toBeTruthy());
    expect(screen.getByText('SHA256:abc')).toBeTruthy();
    expect(screen.queryByText('ssh-ed25519')).toBeNull();
    expect(screen.queryByText('ed25519')).toBeNull();
  });

  it('behaelt trotz fehlendem Typ-Label alle Aktionen der Key-Zeile', async () => {
    render(
      <Provider store={createStore()}>
        <VaultView />
      </Provider>,
    );

    fireEvent.click(await screen.findByRole('tab', { name: /SSH-Keys/ }));

    await waitFor(() => expect(screen.getByText('Deploy Key')).toBeTruthy());
    expect(screen.getByTitle('Öffentlichen Key kopieren')).toBeTruthy();
    expect(screen.getByTitle('Privaten Key kopieren')).toBeTruthy();
    expect(screen.getByTitle('Bearbeiten')).toBeTruthy();
    expect(screen.getByTitle('Löschen')).toBeTruthy();
  });
});
