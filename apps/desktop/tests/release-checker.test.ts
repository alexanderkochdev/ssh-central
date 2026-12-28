import { describe, it, expect, vi } from 'vitest';
import { ReleaseChecker, isNewerVersion, parseVersion } from '../src/main/services/release-checker.js';
import type { FetchLike } from '../src/main/services/release-checker.js';

function makeFetch(response: { status: number; body?: unknown }): FetchLike {
  return vi.fn(async () => ({
    status: response.status,
    json: async () => response.body,
  }));
}

describe('isNewerVersion', () => {
  it('erkennt eine neuere Version', () => {
    expect(isNewerVersion('1.0.0', '1.1.0')).toBe(true);
    expect(isNewerVersion('1.2.0', '2.0.0')).toBe(true);
    expect(isNewerVersion('1.9.0', '1.10.0')).toBe(true);
  });

  it('gleich oder aelter ist kein Update', () => {
    expect(isNewerVersion('1.1.0', '1.1.0')).toBe(false);
    expect(isNewerVersion('1.2.0', '1.1.0')).toBe(false);
  });

  it('Pre-Release (Test-Build) ist aelter als die Release-Version', () => {
    expect(isNewerVersion('1.2.0-3', '1.2.0')).toBe(true);
    expect(isNewerVersion('1.2.0', '1.2.0-3')).toBe(false);
  });

  it('strippt das v-Praefix', () => {
    expect(isNewerVersion('1.0.0', 'v1.1.0')).toBe(true);
  });

  it('vergleicht Develop-Pre-Releases semver-korrekt', () => {
    expect(isNewerVersion('1.4.0-dev.12', '1.4.0-dev.13')).toBe(true);
    expect(isNewerVersion('1.4.0-dev.13', '1.4.0-dev.12')).toBe(false);
    expect(isNewerVersion('1.4.0-dev.13', '1.4.0')).toBe(true);
    expect(isNewerVersion('1.4.0', '1.4.0-dev.13')).toBe(false);
    expect(isNewerVersion('1.3.9', '1.4.0-dev.5')).toBe(true);
    expect(isNewerVersion('1.4.0-dev.5', '1.3.9')).toBe(false);
    expect(isNewerVersion('1.4.0-dev.9', '1.4.0-dev.10')).toBe(true);
  });

  it('ungueltige Versionen ergeben false', () => {
    expect(isNewerVersion('abc', '1.1.0')).toBe(false);
    expect(isNewerVersion('1.1.0', 'nix')).toBe(false);
  });
});

describe('parseVersion', () => {
  it('parst major.minor.patch + optionales Pre-Release', () => {
    expect(parseVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: null });
    expect(parseVersion('1.2.3-4')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: '4' });
    expect(parseVersion('v2.0.0')).toEqual({ major: 2, minor: 0, patch: 0, prerelease: null });
  });

  it('liefert null fuer ungueltige Strings', () => {
    expect(parseVersion('')).toBeNull();
    expect(parseVersion('abc')).toBeNull();
    expect(parseVersion('1.2')).toBeNull();
  });
});

describe('ReleaseChecker', () => {
  it('meldet ein Update, wenn der letzte Release neuer ist', async () => {
    const fetchImpl = makeFetch({
      status: 200,
      body: { tag_name: 'v1.5.0', html_url: 'https://github.com/x/y/releases/tag/v1.5.0' },
    });
    const checker = new ReleaseChecker(fetchImpl, 'alexanderkochdev/local-ssh-central');

    const result = await checker.check('1.4.0');
    expect(result).toEqual({
      current: '1.4.0',
      latest: '1.5.0',
      available: true,
      url: 'https://github.com/x/y/releases/tag/v1.5.0',
      canAutoUpdate: false,
    });
  });

  it('reicht die Auto-Update-Faehigkeit des Builds durch', async () => {
    const fetchImpl = makeFetch({ status: 200, body: { tag_name: 'v1.5.0' } });
    const checker = new ReleaseChecker(fetchImpl);

    expect((await checker.check('1.4.0', true)).canAutoUpdate).toBe(true);
    expect((await checker.check('1.4.0', false)).canAutoUpdate).toBe(false);
    // Auch im Fehlerfall bleibt die Angabe erhalten (UI darf sich darauf verlassen).
    const failing = new ReleaseChecker(makeFetch({ status: 500 }));
    expect((await failing.check('1.4.0', true)).canAutoUpdate).toBe(true);
  });

  it('meldet kein Update, wenn der Release nicht neuer ist', async () => {
    const fetchImpl = makeFetch({ status: 200, body: { tag_name: 'v1.4.0' } });
    const checker = new ReleaseChecker(fetchImpl);

    const result = await checker.check('1.4.0');
    expect(result.available).toBe(false);
    expect(result.latest).toBe('1.4.0');
  });

  it('kein Release / nicht-200 -> kein Update', async () => {
    const checker = new ReleaseChecker(makeFetch({ status: 404 }));
    const result = await checker.check('1.4.0');
    expect(result).toEqual({ current: '1.4.0', latest: null, available: false, canAutoUpdate: false });
  });

  it('Netzwerkfehler wird still abgefangen (kein Update)', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('offline');
    });
    const checker = new ReleaseChecker(fetchImpl as unknown as FetchLike);
    const result = await checker.check('1.4.0');
    expect(result).toEqual({ current: '1.4.0', latest: null, available: false, canAutoUpdate: false });
  });

  it('stable ignoriert Pre-Releases auch wenn die API eines liefert', async () => {
    const fetchImpl = makeFetch({
      status: 200,
      body: { tag_name: 'v1.5.0-dev.2', html_url: 'https://example/release' },
    });
    const checker = new ReleaseChecker(fetchImpl, 'alexanderkochdev/ssh-central', 'stable');

    const result = await checker.check('1.4.0');
    expect(result.available).toBe(false);
    expect(result.latest).toBeNull();
  });

  it('dev fragt die Release-Liste ab und beruecksichtigt -dev.-Pre-Releases', async () => {
    const fetchImpl = makeFetch({
      status: 200,
      body: [
        { tag_name: 'v1.4.0', html_url: 'https://example/stable' },
        { tag_name: 'v1.5.0-dev.2', html_url: 'https://example/dev2' },
        { tag_name: 'v1.5.0-dev.10', html_url: 'https://example/dev10' },
        { tag_name: 'v1.6.0-beta.1', html_url: 'https://example/beta' },
      ],
    });
    const checker = new ReleaseChecker(fetchImpl, 'alexanderkochdev/ssh-central', 'dev');

    const result = await checker.check('1.4.0');
    expect(result.latest).toBe('1.5.0-dev.10');
    expect(result.available).toBe(true);
    expect(result.url).toBe('https://example/dev10');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.github.com/repos/alexanderkochdev/ssh-central/releases?per_page=30',
    );
  });

  it('dev ignoriert fremde Pre-Releases (nicht -dev.) und meldet kein Update', async () => {
    const fetchImpl = makeFetch({
      status: 200,
      body: [{ tag_name: 'v1.4.0-beta.1' }, { tag_name: 'v1.4.0' }],
    });
    const checker = new ReleaseChecker(fetchImpl, 'alexanderkochdev/ssh-central', 'dev');

    const result = await checker.check('1.4.0');
    expect(result.available).toBe(false);
    expect(result.latest).toBe('1.4.0');
  });

  it('dev erkennt ein neueres Dev-Pre-Release gegenueber einer aelteren Dev-Version', async () => {
    const fetchImpl = makeFetch({
      status: 200,
      body: [{ tag_name: 'v1.4.0-dev.13' }, { tag_name: 'v1.4.0-dev.12' }],
    });
    const checker = new ReleaseChecker(fetchImpl, 'alexanderkochdev/ssh-central', 'dev');

    const result = await checker.check('1.4.0-dev.12');
    expect(result.latest).toBe('1.4.0-dev.13');
    expect(result.available).toBe(true);
  });

  it('stable bietet einem Develop-Build die letzte Stable-Version an, auch wenn sie aelter ist', async () => {
    const fetchImpl = vi.fn(async () => ({ status: 200, json: async () => ({ tag_name: 'v1.7.0' }) }));
    const checker = new ReleaseChecker(fetchImpl);

    expect(await checker.check('1.7.1-dev.143', true, 'stable')).toMatchObject({
      latest: '1.7.0',
      available: true,
      isStableSwitch: true,
    });
    // Ein neueres Stable ist ein normales Update, eine Stable-Installation wird nie heruntergestuft.
    const update = await checker.check('1.7.0-dev.5', true, 'stable');
    expect(update.available).toBe(true);
    expect(update.isStableSwitch).toBeUndefined();
    expect((await checker.check('1.7.1', true, 'stable')).available).toBe(false);
  });

  it('setChannel wechselt die Filterung', async () => {
    const fetchImpl = makeFetch({ status: 200, body: { tag_name: 'v1.5.0-dev.1' } });
    const checker = new ReleaseChecker(fetchImpl);
    expect((await checker.check('1.4.0')).available).toBe(false);

    checker.setChannel('dev');
    expect(checker.getChannel()).toBe('dev');
    // stable nutzte /latest; dev nutzt die Liste (auch Einzelobjekt wird toleriert).
    expect((await checker.check('1.4.0')).available).toBe(true);
    expect(fetchImpl).toHaveBeenLastCalledWith(
      'https://api.github.com/repos/alexanderkochdev/ssh-central/releases?per_page=30',
    );
  });
});
