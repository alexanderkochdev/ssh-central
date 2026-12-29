import { de, type TranslationKey } from './de.js';
import { en } from './en.js';

export type Locale = 'de' | 'en';

/**
 * Uebersetzungen fuer SSH Central.
 *
 * Struktur: pro Sprache ein Ordner (`src/i18n/de/`, `src/i18n/en/`) mit gleichen
 * Dateinamen pro Inhalt (common, hosts, vault, settings, sftp, terminal).
 * Neue Strings immer in BEIDEN Sprachen pflegen, sonst bricht der Typecheck. Deutsche Texte nutzen Umlaute (ü, ä, ö).
 */
export const translations: Record<Locale, Record<TranslationKey, string>> = { de, en };

export type { TranslationKey };

/** Werte fuer Platzhalter im Text, z.B. `{name}`. */
export type TranslationParams = Record<string, string | number>;

/** Signatur von `t()`: nur vorhandene Schluessel, Platzhalter als zweites Argument. */
export type Translate = (key: TranslationKey, params?: TranslationParams) => string;

/** Loest einen Schluessel auf und setzt die Platzhalter ein. Unbekannte Platzhalter bleiben sichtbar stehen. */
export function translate(locale: Locale, key: TranslationKey, params: TranslationParams = {}): string {
  const text: string = translations[locale]?.[key] ?? translations.en[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => String(params[name] ?? placeholder));
}
