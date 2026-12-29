import { parseErrorCode } from '@ssh-central/ipc-contracts';
import { translations, type Translate, type TranslationKey } from './translations.js';

/** Vorspann, den Electron jedem Fehler aus `ipcRenderer.invoke` voranstellt. */
const IPC_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/;

/**
 * Text eines Fehlers in der App-Sprache. Fehler ohne bekannten Code (Betriebssystem, SSH-Server) bleiben im
 * Original, aber ohne den technischen Vorspann von Electron.
 */
export function errorText(error: unknown, t: Translate): string {
  const message = error instanceof Error ? error.message : String(error);
  const { text, code, params } = parseErrorCode(message.replace(IPC_PREFIX, ''));
  const key = `error.${code}`;
  return Object.hasOwn(translations.en, key) ? t(key as TranslationKey, params) : text;
}
