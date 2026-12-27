// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { IpcChannels, type SftpEvent } from '@ssh-central/ipc-contracts';
import { NotificationBridge } from '../src/components/NotificationBridge.js';
import { NotificationsContainer } from '../src/components/NotificationsContainer.js';
import { store } from '../src/store/index.js';
import { clearNotifications } from '../src/store/notificationsSlice.js';
import { useSettingsStore } from '../src/store/settings-store.js';

/** Rendert Bridge + Toasts und liefert das vom Main gesendete SFTP-Event nach. */
function renderWithEvent(language: 'de' | 'en', event: SftpEvent) {
  const listeners = new Map<string, (payload: unknown) => void>();
  (window as unknown as { api: unknown }).api = {
    onEvent: vi.fn((channel: string, listener: (payload: unknown) => void) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    }),
  };
  useSettingsStore.setState((s) => ({ user: { ...s.user, language } }));
  render(
    <Provider store={store}>
      <NotificationBridge />
      <NotificationsContainer />
    </Provider>,
  );
  act(() => listeners.get(IpcChannels.sftpEvent)!(event));
}

afterEach(() => {
  cleanup();
  store.dispatch(clearNotifications());
});

describe('NotificationBridge: remoteEditFailed', () => {
  const event = { type: 'remoteEditFailed', remotePath: '/etc/motd', localPath: '/tmp/x/motd' } as const;

  it('nennt Ursache und Ort der lokalen Fassung', () => {
    renderWithEvent('de', { ...event, error: 'Permission denied' });
    expect(screen.getByText('Änderung nicht hochgeladen')).toBeTruthy();
    expect(screen.getByText('/etc/motd: Permission denied – Lokale Fassung: /tmp/x/motd')).toBeTruthy();
  });

  it('meldet einen Verbindungsabbruch auf Englisch', () => {
    renderWithEvent('en', event);
    expect(screen.getByText('Change not uploaded')).toBeTruthy();
    expect(screen.getByText('/etc/motd: Connection closed – Local copy: /tmp/x/motd')).toBeTruthy();
  });
});
