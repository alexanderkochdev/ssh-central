import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitHubTokenStore } from '../src/main/plugin/github-token-store.js';
import { fakeSafeStorage } from './helpers/safe-storage.js';

const TOKEN = 'github_pat_geheim';
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'token-store-'));
  file = join(dir, 'neu', 'token.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('speichert verschluesselt, liest nach Neustart und loescht', async () => {
  const store = new GitHubTokenStore(file, () => fakeSafeStorage());
  expect(await store.status()).toEqual({ configured: false });
  expect(await store.set(`  ${TOKEN}\n`)).toEqual({ configured: true });
  const raw = await readFile(file, 'utf8');
  expect(raw).not.toContain(TOKEN);
  expect(raw).not.toContain(Buffer.from(TOKEN).toString('base64'));

  const restarted = new GitHubTokenStore(file, () => fakeSafeStorage());
  expect(await restarted.read()).toBe(TOKEN);
  expect(await restarted.clear()).toEqual({ configured: false });
  expect(await restarted.read()).toBeNull();
  expect(await restarted.clear()).toEqual({ configured: false });
});

it.each([
  ['fehlt', undefined],
  ['nicht verfuegbar', fakeSafeStorage({ isEncryptionAvailable: () => false })],
  ['basic_text', fakeSafeStorage({ getSelectedStorageBackend: () => 'basic_text' })],
])('lehnt das Speichern ohne sicheren Keystore ab: %s', async (_label, safe) => {
  const store = new GitHubTokenStore(file, () => safe);
  await expect(store.set(TOKEN)).rejects.toMatchObject({ code: 'keystoreUnavailable' });
  expect(await store.read()).toBeNull();
  await expect(readFile(file)).rejects.toThrow();
});

it.each(['', '   ', 'a b', 'token\r\nX-Evil: 1', 'tökén', 'x'.repeat(513), 42, null, undefined, {}])(
  'lehnt %j als Token ab',
  async (value) => {
    const store = new GitHubTokenStore(file, () => fakeSafeStorage());
    await expect(store.set(value)).rejects.toMatchObject({ code: 'tokenRejected' });
  },
);

it.each(['kein json', '{}', '{"token":5}', 'null', '{"token":"AAAA"}'])('uebersteht kaputte Datei %j', async (raw) => {
  const path = join(dir, 'token.json');
  await writeFile(path, raw);
  expect(await new GitHubTokenStore(path, () => fakeSafeStorage()).status()).toEqual({ configured: false });
});
