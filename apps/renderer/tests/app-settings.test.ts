import { describe, it, expect } from 'vitest';
import { isDevelopChannel, parseUpdateChannel, shouldCheckForUpdate } from '../src/components/settings/app-settings.js';

describe('Update-Kanal Logik', () => {
  it('normalisiert ungueltige Kanaele auf stable', () => {
    expect(parseUpdateChannel('dev')).toBe('dev');
    expect(parseUpdateChannel('stable')).toBe('stable');
    expect(parseUpdateChannel('nightly')).toBe('stable');
    expect(parseUpdateChannel(undefined)).toBe('stable');
    expect(parseUpdateChannel(null)).toBe('stable');
  });

  it('zeigt die Develop-Warnung nur bei dev', () => {
    expect(isDevelopChannel('dev')).toBe(true);
    expect(isDevelopChannel('stable')).toBe(false);
  });

  it('prueft nur bei tatsaechlich geaendertem Kanal', () => {
    expect(shouldCheckForUpdate('stable', 'dev')).toBe(true);
    expect(shouldCheckForUpdate('dev', 'stable')).toBe(true);
    expect(shouldCheckForUpdate('stable', 'stable')).toBe(false);
    expect(shouldCheckForUpdate('dev', 'dev')).toBe(false);
  });
});
