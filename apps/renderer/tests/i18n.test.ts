import { describe, it, expect } from 'vitest';
import {
  USER_SETTINGS_DEFINITIONS,
  USER_SETTINGS_SECTIONS,
  VAULT_SETTINGS_DEFINITIONS,
  VAULT_SETTINGS_SECTIONS,
} from '@ssh-central/ipc-contracts';
import { translate, translations, type TranslationKey } from '../src/i18n/translations.js';

describe('translate', () => {
  it('liefert den Wert der gewaehlten Sprache', () => {
    expect(translate('de', 'app.title')).toBe(translations.de['app.title']);
  });

  it('setzt Platzhalter ein, auch mehrfach und mit Sonderzeichen; unbekannte bleiben stehen', () => {
    expect(translate('de', 'plugins.remote.updated', { name: '$& {version}', version: 2 })).toBe(
      '$& {version} wurde auf 2 aktualisiert.',
    );
    expect(translate('en', 'update.body')).toContain('{version}');
  });

  it('liefert den Key selbst fuer unbekannte Keys', () => {
    expect(translate('de', 'völlig.unbekannt' as TranslationKey)).toBe('völlig.unbekannt');
    expect(translate('en', 'völlig.unbekannt' as TranslationKey)).toBe('völlig.unbekannt');
  });
});

describe('i18n-Paritaet (Qualitaetsgarantie)', () => {
  it('DE und EN haben identische Key-Sets (keine fehlenden Uebersetzungen)', () => {
    const deKeys = Object.keys(translations.de).sort();
    const enKeys = Object.keys(translations.en).sort();
    expect(deKeys).toEqual(enKeys);
  });

  it('DE und EN enthalten keine leeren Werte', () => {
    for (const [key, value] of Object.entries(translations.de)) {
      expect(value.trim(), `DE-Key "${key}" ist leer`).not.toBe('');
    }
    for (const [key, value] of Object.entries(translations.en)) {
      expect(value.trim(), `EN-Key "${key}" ist leer`).not.toBe('');
    }
  });

  it('liefert fuer keinen registrierten Key den Key selbst zurueck (kein Missing-Key im UI)', () => {
    for (const key of Object.keys(translations.de) as TranslationKey[]) {
      expect(translate('de', key), `DE fehlt fuer "${key}"`).not.toBe(key);
      expect(translate('en', key), `EN fehlt fuer "${key}"`).not.toBe(key);
    }
  });

  it('DE und EN haben je Schluessel dieselben Platzhalter', () => {
    const placeholders = (text: string) => [...new Set(text.match(/\{\w+\}/g))].sort();
    for (const key of Object.keys(translations.de) as TranslationKey[]) {
      expect(placeholders(translations.en[key]), key).toEqual(placeholders(translations.de[key]));
    }
  });

  it('jeder Text des Settings-Schemas ist uebersetzt', () => {
    const definitions = [...USER_SETTINGS_DEFINITIONS, ...VAULT_SETTINGS_DEFINITIONS];
    const keys = [
      ...definitions.flatMap((d) => [d.label, d.description, ...(d.options ?? []).map((option) => option.label)]),
      ...[...USER_SETTINGS_SECTIONS, ...VAULT_SETTINGS_SECTIONS].flatMap((s) => [s.title, s.description]),
    ].filter((key) => key !== undefined);
    expect(keys.filter((key) => !(key in translations.de))).toEqual([]);
  });

  it('deutsche Texte verwenden Umlaute', () => {
    const transliterated =
      /\b\w*(fuer|ueber|aender|oeffn|koenn|loesch|zurueck|schluess|waehl|groess|pruef|naech|verfueg|bestaet|moecht|ungueltig|haelt)\w*/i;
    expect(Object.values(translations.de).filter((text) => transliterated.test(text))).toEqual([]);
  });
});
