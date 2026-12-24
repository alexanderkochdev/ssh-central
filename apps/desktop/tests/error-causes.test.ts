import { describe, expect, it } from 'vitest';
import { describeCauses } from '../src/main/services/error-causes.js';

describe('describeCauses', () => {
  it('listet die Kette mit Fehlercodes auf', () => {
    const inner = Object.assign(new Error('Modul nicht gefunden'), { code: 'ERR_DLOPEN_FAILED' });
    const error = new Error('aussen', { cause: new Error('mitte', { cause: inner }) });
    expect(describeCauses(error)).toEqual(['cause: mitte', 'cause: [ERR_DLOPEN_FAILED] Modul nicht gefunden']);
  });

  it('ist leer ohne Ursache und bricht zyklische Ketten ab', () => {
    expect(describeCauses(new Error('falsches Passwort'))).toEqual([]);
    expect(describeCauses('kein Error')).toEqual([]);
    const cyclic = new Error('zyklisch');
    cyclic.cause = cyclic;
    expect(describeCauses(cyclic).length).toBeLessThanOrEqual(10);
  });
});
