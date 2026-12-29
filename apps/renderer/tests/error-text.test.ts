import { describe, expect, it } from 'vitest';
import { parseErrorCode, withErrorCode } from '@ssh-central/ipc-contracts';
import { errorText } from '../src/i18n/error-text.js';
import { translate, type Locale, type Translate } from '../src/i18n/translations.js';

const inLanguage =
  (locale: Locale): Translate =>
  (key, params) =>
    translate(locale, key, params);
const overIpc = (message: string) =>
  new Error(`Error invoking remote method 'vault:entryUpdate': VaultError: ${message}`);

describe('errorText', () => {
  it('uebersetzt Fehler mit Code samt Werten und ohne Electron-Vorspann', () => {
    const error = overIpc(withErrorCode('Zu viele Fehlversuche.', 'vault.tooManyAttempts', { seconds: 4 }));
    expect(errorText(error, inLanguage('de'))).toBe('Zu viele Fehlversuche. Bitte in 4 s erneut versuchen.');
    expect(errorText(error, inLanguage('en'))).toBe('Too many failed attempts. Please try again in 4 s.');
  });

  it('uebersetzt auch Meldungen, die als reiner Text ankommen', () => {
    expect(errorText(withErrorCode('Host nicht gefunden.', 'host.missing'), inLanguage('en'))).toBe('Host not found.');
  });

  it('laesst Meldungen fremder Systeme im Original', () => {
    expect(errorText(overIpc('connect ECONNREFUSED 10.0.0.1:22'), inLanguage('en'))).toBe(
      'connect ECONNREFUSED 10.0.0.1:22',
    );
    expect(errorText('Permission denied [#gibt.es.nicht]', inLanguage('en'))).toBe('Permission denied');
  });

  it('parseErrorCode uebersteht kaputte Werte', () => {
    expect(parseErrorCode('Text [#vault.locked {kaputt}]')).toEqual({ text: 'Text', code: 'vault.locked' });
    expect(parseErrorCode('Text [1]')).toEqual({ text: 'Text [1]' });
  });
});
