import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';

export interface EditContextMenuParams {
  isEditable: boolean;
  selectionText: string;
  editFlags: {
    canCut: boolean;
    canCopy: boolean;
    canPaste: boolean;
    canSelectAll: boolean;
  };
}

/** Baut das native Kontextmenue fuer Eingabefelder (Ausschneiden/Kopieren/Einfuegen/Alles). */
export function buildEditContextMenuTemplate(params: EditContextMenuParams): MenuItemConstructorOptions[] {
  if (params.isEditable) {
    return [
      { role: 'cut', enabled: params.editFlags.canCut },
      { role: 'copy', enabled: params.editFlags.canCopy },
      { role: 'paste', enabled: params.editFlags.canPaste },
      { type: 'separator' },
      { role: 'selectAll', enabled: params.editFlags.canSelectAll },
    ];
  }
  if (params.selectionText) {
    return [{ role: 'copy' }];
  }
  return [];
}

/**
 * Haengt ein Kontextmenue an ein Fenster. Electron zeigt fuer Textfelder standardmaessig
 * kein Rechtsklick-Menue an; damit funktioniert "Einfuegen" auch per Kontextmenue.
 */
export function attachEditContextMenu(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params) => {
    const template = buildEditContextMenuTemplate(params);
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window: win });
    }
  });
}
