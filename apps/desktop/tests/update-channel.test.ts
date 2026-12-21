import { describe, it, expect } from 'vitest';
import { defaultUpdateChannel, isDevelopBuild, resolveUpdateChannel } from '../src/main/services/update-channel.js';

describe('isDevelopBuild', () => {
  it('erkennt Develop-Pre-Release-Versionen', () => {
    expect(isDevelopBuild('1.6.1-dev.80')).toBe(true);
    expect(isDevelopBuild('v1.6.1-dev.80')).toBe(true);
  });

  it('lehnt stabile, fremde Pre-Releases und ungueltige Versionen ab', () => {
    expect(isDevelopBuild('1.6.0')).toBe(false);
    expect(isDevelopBuild('1.6.1-beta.1')).toBe(false);
    expect(isDevelopBuild('1.6.1-dev')).toBe(false);
    expect(isDevelopBuild('')).toBe(false);
    expect(isDevelopBuild('kaputt')).toBe(false);
  });
});

describe('defaultUpdateChannel', () => {
  it('Dev-Build ohne Einstellung nutzt develop', () => {
    expect(defaultUpdateChannel('1.6.1-dev.80')).toBe('dev');
  });

  it('Stable-Build ohne Einstellung nutzt stable', () => {
    expect(defaultUpdateChannel('1.6.0')).toBe('stable');
    expect(defaultUpdateChannel('1.6.1-beta.1')).toBe('stable');
    expect(defaultUpdateChannel('')).toBe('stable');
  });
});

describe('resolveUpdateChannel', () => {
  it('gespeicherter Kanal gewinnt auf Dev-Build (stable bleibt stable)', () => {
    expect(resolveUpdateChannel('stable', '1.6.1-dev.80')).toBe('stable');
  });

  it('gespeicherter Kanal gewinnt auf Stable-Build (dev bleibt dev)', () => {
    expect(resolveUpdateChannel('dev', '1.6.0')).toBe('dev');
  });

  it('ohne gespeicherten Kanal entscheidet die installierte Version', () => {
    expect(resolveUpdateChannel(undefined, '1.6.1-dev.80')).toBe('dev');
    expect(resolveUpdateChannel(undefined, '1.6.0')).toBe('stable');
  });
});
