import { describe, expect, it } from 'vitest';
import { isSameRepo, parsePluginUrl, parseRepositoryField, parseRepoSlug } from '../src/main/plugin/plugin-repo.js';

describe('parsePluginUrl', () => {
  it.each([
    'https://github.com/acme/tools',
    'https://github.com/acme/tools/',
    'https://github.com/acme/tools.git',
    'https://github.com/acme/tools/releases',
    'https://github.com/acme/tools/releases/latest',
    'https://github.com/acme/tools/tree/main',
    'https://github.com/acme/tools/tree/feature/x/src',
    'https://github.com/acme/tools?tab=readme-ov-file#install',
    'HTTPS://GitHub.com/acme/tools',
    '  https://github.com/acme/tools\n',
    'acme/tools',
  ])('erkennt das Repo in %j', (input) => {
    expect(parsePluginUrl(input)).toEqual({ repo: 'acme/tools', tag: null });
  });

  it('uebernimmt ein ausdruecklich genanntes Release', () => {
    expect(parsePluginUrl('https://github.com/acme/tools/releases/tag/v1.2.3')).toEqual({
      repo: 'acme/tools',
      tag: 'v1.2.3',
    });
    expect(parsePluginUrl('https://github.com/acme/tools/releases/tag/v1.2.3%2Bb1')?.tag).toBe('v1.2.3+b1');
  });

  it.each([
    '',
    'tools',
    'a/b/c',
    '../tools',
    'acme/..',
    'http://github.com/acme/tools',
    'ssh://git@github.com/acme/tools',
    'git@github.com:acme/tools.git',
    'https://github.com.evil.com/acme/tools',
    'https://evil.com/github.com/acme/tools',
    'https://github.com@evil.com/acme/tools',
    'https://user:pass@github.com/acme/tools',
    'https://token@github.com/acme/tools',
    'https://github.com:443/acme/tools',
    'https://github.com:8443/acme/tools',
    'https://www.github.com/acme/tools',
    'https://gist.github.com/acme/tools',
    'https://gitlab.com/acme/tools',
    'https://github.com',
    'https://github.com/acme',
    'https://github.com//acme/tools',
    'https://github.com/acme/tools//releases',
    'https://github.com/acme/../evil/tools',
    'https://github.com/acme/%2e%2e',
    'https://github.com/acme/tools/tree/%2e%2e/%2e%2e/evil/x',
    'https://github.com/acme/tools%2Fevil',
    'https://github.com/acme%2Fevil/tools',
    'https://github.com/acme/tools%zz',
    'https://github.com\\acme\\tools',
    'https:\\\\github.com/acme/tools',
    'https://github.com/acme/to ols',
    'https://github.com/acme/tools\nHost: evil',
    'https://github.com/acme/t\u043eols',
    'https://github.com/-acme/tools',
    'https://github.com/acme/tools/issues/1',
    'https://github.com/acme/tools/tree',
    'https://github.com/acme/tools/releases/tag',
    'https://github.com/acme/tools/releases/tag/',
    'https://github.com/acme/tools/releases/tag/a%2Fb',
    'https://github.com/acme/tools/releases/tag/..',
    'https://github.com/acme/tools/releases/tag/v1/x',
    'https://github.com/acme/tools/releases/download/v1/x.zip',
    `https://github.com/acme/${'a'.repeat(101)}`,
    `https://github.com/${'a'.repeat(40)}/tools`,
    `https://github.com/acme/tools/tree/${'a'.repeat(600)}`,
    undefined,
    null,
    42,
    {},
    ['acme/tools'],
  ])('lehnt %j ab', (input) => {
    expect(parsePluginUrl(input)).toBeNull();
  });
});

describe('parseRepositoryField', () => {
  it.each([
    'acme/tools',
    'github:acme/tools',
    'https://github.com/acme/tools',
    'git+https://github.com/acme/tools.git',
    { type: 'git', url: 'git+https://github.com/acme/tools.git' },
  ])('liest %j', (value) => {
    expect(parseRepositoryField(value)).toBe('acme/tools');
  });

  it.each([undefined, null, 7, {}, { url: 5 }, 'gitlab:acme/tools', 'https://evil.com/acme/tools', 'github:a/b/c'])(
    'ignoriert %j',
    (value) => {
      expect(parseRepositoryField(value)).toBeNull();
    },
  );
});

it('vergleicht Repos ohne Gross-/Kleinschreibung', () => {
  expect(isSameRepo('Acme/Tools', 'acme/tools')).toBe(true);
  expect(isSameRepo('acme/tools', 'acme/tools2')).toBe(false);
  expect(parseRepoSlug('acme/.git')).toBeNull();
});
