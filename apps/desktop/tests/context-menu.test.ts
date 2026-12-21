import { describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: class {},
  Menu: { buildFromTemplate: vi.fn() },
}));

import { buildEditContextMenuTemplate } from '../src/main/context-menu.js';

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
