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

/** Baut das native Kontextmenü für Eingabefelder (Ausschneiden/Kopieren/Einfügen/Alles). */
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
 * Hängt ein Kontextmenü an ein Fenster. Electron zeigt für Textfelder standardmäßig
 * kein Rechtsklick-Menü an; damit funktioniert "Einfügen" auch per Kontextmenü.
 * Gibt eine Abmelde-Funktion zurück, damit der Listener beim Fensterschließen entfernt wird.
 */
export function attachEditContextMenu(win: BrowserWindow): () => void {
  const listener = (_event: unknown, params: Parameters<typeof buildEditContextMenuTemplate>[0]): void => {
    const template = buildEditContextMenuTemplate(params);
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window: win });
    }
  };
  // Merken: Nach `closed` wirft schon der Zugriff auf `win.webContents`.
  const { webContents } = win;
  webContents.on('context-menu', listener);
  return () => {
    if (!webContents.isDestroyed()) {
      webContents.removeListener('context-menu', listener);
    }
  };
}
