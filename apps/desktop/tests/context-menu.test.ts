import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';

const popup = vi.fn();
vi.mock('electron', () => ({
  BrowserWindow: class {},
  Menu: { buildFromTemplate: vi.fn(() => ({ popup })) },
}));

import { Menu } from 'electron';
import { attachEditContextMenu, buildEditContextMenuTemplate } from '../src/main/context-menu.js';

const flags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true };

describe('buildEditContextMenuTemplate', () => {
  it('liefert im Eingabefeld die Bearbeitungs-Rollen inklusive Einfuegen', () => {
    const template = buildEditContextMenuTemplate({ isEditable: true, selectionText: '', editFlags: flags });
    expect(template.map((item) => item.role ?? item.type)).toEqual(['cut', 'copy', 'paste', 'separator', 'selectAll']);
    expect(template.every((item) => item.type === 'separator' || item.enabled === true)).toBe(true);
  });

  it('liefert bei markiertem Text ausserhalb von Eingabefeldern nur Kopieren', () => {
    const template = buildEditContextMenuTemplate({
      isEditable: false,
      selectionText: 'ausgewaehlt',
      editFlags: flags,
    });
    expect(template).toEqual([{ role: 'copy' }]);
  });

  it('liefert ohne Eingabefeld und ohne Auswahl kein Menue', () => {
    expect(buildEditContextMenuTemplate({ isEditable: false, selectionText: '', editFlags: flags })).toEqual([]);
  });
});

describe('attachEditContextMenu', () => {
  it('registriert den Listener und entfernt ihn ueber die Abmelde-Funktion', () => {
    const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false });
    const win = { webContents } as never;

    const detach = attachEditContextMenu(win);
    expect(webContents.listenerCount('context-menu')).toBe(1);
    webContents.emit('context-menu', {}, { isEditable: true, selectionText: '', editFlags: flags });
    expect(Menu.buildFromTemplate).toHaveBeenCalled();
    expect(popup).toHaveBeenCalled();

    detach();
    expect(webContents.listenerCount('context-menu')).toBe(0);
  });

  it('Abmelden nach dem Schliessen greift nicht mehr auf das zerstoerte Fenster zu', () => {
    const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => true });
    let isClosed = false;
    const win = {
      get webContents() {
        if (isClosed) {
          throw new TypeError('Object has been destroyed');
        }
        return webContents;
      },
    } as never;

    const detach = attachEditContextMenu(win);
    isClosed = true;
    expect(detach).not.toThrow();
  });
});
