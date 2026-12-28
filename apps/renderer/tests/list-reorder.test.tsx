// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import {
  VAULT_SETTINGS_DEFAULTS,
  type Host,
  type VaultSettingsPatch,
  type VaultSettingsValues,
} from '@ssh-central/ipc-contracts';
import { applyOrder, moveToSlot } from '../src/components/reordering/list-order.js';
import { HostsView } from '../src/features/hosts/HostsView.js';
import { VaultView } from '../src/features/vault/VaultView.js';
import { useHostsStore } from '../src/store/hosts-store.js';
import notificationsReducer from '../src/store/notificationsSlice.js';
import { useSettingsStore } from '../src/store/settings-store.js';

vi.mock('react-virtuoso', () => ({
  Virtuoso: ({ data, itemContent }: { data: unknown[]; itemContent: (index: number, item: unknown) => ReactNode }) => (
    <div>
      {data.map((item, index) => (
        <div key={index}>{itemContent(index, item)}</div>
      ))}
    </div>
  ),
}));

const NAMES = ['alpha', 'beta', 'gamma'];
const hosts = NAMES.map(
  (name) =>
    ({ id: name, name, host: 'h', port: 22, username: 'u', authMethod: 'password', tags: [] }) as unknown as Host,
);
const entries = [
  ...NAMES.map((id) => ({ id, title: id, userName: '', hasKeyData: false })),
  ...NAMES.map((id) => ({ id: `key-${id}`, title: `key-${id}`, userName: '', hasKeyData: true })),
];

let setVault: ReturnType<typeof vi.fn>;
let stored: VaultSettingsValues;
let openTerminal: ReturnType<typeof vi.fn>;

function renderView(view: ReactNode) {
  const store = configureStore({ reducer: { notifications: notificationsReducer } });
  render(<Provider store={store}>{view}</Provider>);
  return store;
}

const handles = () => screen.getAllByRole('button', { name: /Ziehen zum Verschieben|Zum Verschieben/, hidden: true });
const shownNames = () => screen.getAllByText(/^(key-)?(alpha|beta|gamma)$/).map((element) => element.textContent);

/** jsdom kennt kein Layout: jede Zeile hat Hoehe 0, `clientY` -1 trifft die obere und 1 die untere Haelfte. */
function dragTo(from: number, to: number, half: 'upper' | 'lower') {
  const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn() };
  const target = handles()[to]!.closest('li')!;
  const position = new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: half === 'upper' ? -1 : 1 });
  Object.defineProperty(position, 'dataTransfer', { value: dataTransfer });
  fireEvent.dragStart(handles()[from]!, { dataTransfer });
  expect(fireEvent.dragOver(target, { dataTransfer })).toBe(false);
  fireEvent(target, position);
}

/** Wie der Main: nur die uebergebenen Listen aendern. */
function save(patch: VaultSettingsPatch): VaultSettingsValues {
  stored = { ...stored, listOrder: { ...stored.listOrder, ...patch.listOrder } };
  return stored;
}

beforeEach(() => {
  stored = { ...VAULT_SETTINGS_DEFAULTS };
  setVault = vi.fn(async (patch: VaultSettingsPatch) => save(patch));
  openTerminal = vi.fn();
  (window as unknown as Record<string, unknown>).api = {
    hosts: { list: vi.fn().mockResolvedValue(hosts) },
    vault: { entries: { list: vi.fn().mockResolvedValue(entries) } },
    settings: { setVault },
    windows: { openTerminal },
  };
  useHostsStore.setState({ hosts, loaded: true });
  useSettingsStore.setState({ vault: { ...VAULT_SETTINGS_DEFAULTS }, pendingListOrder: {} });
});

describe('Reihenfolge (pure)', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('applyOrder: unbekannte IDs ignorieren, neue Eintraege ans Ende', () => {
    expect(applyOrder(items, [])).toBe(items);
    expect(applyOrder(items, ['c', 'geloescht', 'a']).map((item) => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('moveToSlot: verschiebt in beide Richtungen', () => {
    expect(moveToSlot(['a', 'b', 'c'], 'a', 3)).toEqual(['b', 'c', 'a']);
    expect(moveToSlot(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b']);
    expect(moveToSlot(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'a', 'c']);
  });

  it('moveToSlot: null ohne Aenderung oder ausserhalb der Liste', () => {
    for (const slot of [-1, 1, 2, 4]) {
      expect(moveToSlot(['a', 'b', 'c'], 'b', slot)).toBeNull();
    }
    expect(moveToSlot(['a'], 'fremd', 0)).toBeNull();
  });
});

describe('Listen umsortieren', () => {
  it('Hosts: Ziehen speichert die neue Reihenfolge und verbindet nicht', async () => {
    renderView(<HostsView />);
    dragTo(0, 2, 'lower');
    expect(shownNames()).toEqual(['beta', 'gamma', 'alpha']); // sofort, vor dem Speichern
    await waitFor(() =>
      expect(useSettingsStore.getState().pendingListOrder).not.toHaveProperty('hosts', expect.anything()),
    );
    expect(shownNames()).toEqual(['beta', 'gamma', 'alpha']);
    expect(setVault).toHaveBeenCalledExactlyOnceWith({
      listOrder: { hosts: ['beta', 'gamma', 'alpha'] },
    });
    expect(openTerminal).not.toHaveBeenCalled();
  });

  it('Passwoerter und Keys haben getrennte Reihenfolgen', async () => {
    renderView(<VaultView />);
    await screen.findByText('alpha');
    dragTo(2, 0, 'upper');
    fireEvent.click(screen.getByRole('tab', { name: /Keys/ }));
    dragTo(1, 0, 'upper');
    expect(shownNames()).toEqual(['key-beta', 'key-alpha', 'key-gamma']);
    await waitFor(() =>
      expect(useSettingsStore.getState().vault.listOrder).toEqual({
        hosts: [],
        passwords: ['gamma', 'alpha', 'beta'],
        keys: ['key-beta', 'key-alpha', 'key-gamma'],
      }),
    );
  });

  it('Pfeiltasten verschieben und der Fokus folgt dem Eintrag', async () => {
    renderView(<HostsView />);
    fireEvent.keyDown(handles()[0]!, { key: 'ArrowDown' });
    expect(shownNames()).toEqual(['beta', 'alpha', 'gamma']);
    expect(document.activeElement).toBe(handles()[1]);
    fireEvent.keyDown(handles()[1]!, { key: 'ArrowUp' });
    expect(shownNames()).toEqual(NAMES);
    fireEvent.keyDown(handles()[0]!, { key: 'ArrowUp' });
    await waitFor(() =>
      expect(useSettingsStore.getState().pendingListOrder).not.toHaveProperty('hosts', expect.anything()),
    );
    expect(setVault).toHaveBeenCalledTimes(2);
  });

  it('Bei aktiver Sortierung gesperrt, "Eigene Reihenfolge" gibt wieder frei', () => {
    renderView(<HostsView />);
    fireEvent.click(screen.getByTitle('Sortieren nach'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Name' }));
    expect(handles().every((handle) => (handle as HTMLButtonElement).disabled && !handle.draggable)).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Eigene Reihenfolge' }));
    expect(handles().some((handle) => (handle as HTMLButtonElement).disabled)).toBe(false);
  });

  it('Fehler beim Speichern: alte Reihenfolge und Meldung', async () => {
    setVault.mockRejectedValue(new Error('Datei gesperrt'));
    const store = renderView(<HostsView />);
    dragTo(0, 1, 'lower');
    await waitFor(() => expect(store.getState().notifications.items).toHaveLength(1));
    expect(shownNames()).toEqual(NAMES);
  });

  it('Schnelles Mehrfach-Verschieben: ein Schreibvorgang zur Zeit, danach nur noch der letzte Stand', async () => {
    const answers: Array<() => void> = [];
    setVault.mockImplementation(
      (patch: VaultSettingsPatch) => new Promise((resolve) => answers.push(() => resolve(save(patch)))),
    );
    renderView(<HostsView />);
    dragTo(0, 2, 'lower');
    dragTo(0, 2, 'lower');
    dragTo(0, 1, 'lower');
    expect(shownNames()).toEqual(['alpha', 'gamma', 'beta']);
    expect(setVault).toHaveBeenCalledTimes(1);
    await act(async () => answers[0]!());
    expect(shownNames()).toEqual(['alpha', 'gamma', 'beta']);
    await act(async () => answers[1]!());
    expect(shownNames()).toEqual(['alpha', 'gamma', 'beta']);
    expect(setVault).toHaveBeenCalledTimes(2);
    expect(stored.listOrder.hosts).toEqual(['alpha', 'gamma', 'beta']);
  });

  it('Drag ohne dragend (Zeile weggescrollt) endet mit der naechsten Mausbewegung', () => {
    renderView(<HostsView />);
    fireEvent.dragStart(handles()[0]!, { dataTransfer: { setData: vi.fn(), setDragImage: vi.fn() } });
    fireEvent(window, new MouseEvent('pointermove', { buttons: 0 }));
    expect(fireEvent.dragOver(handles()[2]!.closest('li')!, { dataTransfer: {} })).toBe(true);
  });
});
