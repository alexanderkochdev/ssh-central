import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KdbxVault } from '../src/kdbx-vault.js';
import { cheapVault } from './kdf-helpers.js';

const PASSWORD = 'pw-1234567890';
const locked = () => Object.assign(new Error('operation not permitted'), { code: 'EPERM' });

const passwordOf = (vault: KdbxVault, id: string) =>
  vault.listEntries().find((entry) => entry.id === id)?.fields.password;

describe('Speichern, waehrend ein anderes Programm die Datei festhaelt', () => {
  let dir: string;
  let vault: KdbxVault;
  let id: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'ssh-central-locked-'));
    vault = cheapVault(join(dir, 'vault.kdbx'));
    await vault.create(PASSWORD);
    id = await vault.createEntry({ title: 'Server', password: 'alt' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('eine kurze Sperre wird abgewartet', async () => {
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(locked()).mockRejectedValueOnce(locked());
    await vault.updateEntry(id, { password: 'neu' });
    expect(rename).toHaveBeenCalledTimes(3);
    expect(passwordOf(vault, id)).toBe('neu');
  });

  it('eine dauerhafte Sperre meldet den Grund und laesst Datei und Stand unveraendert', async () => {
    const before = await fs.readFile(join(dir, 'vault.kdbx'));
    vi.spyOn(fs, 'rename').mockRejectedValue(locked());
    await expect(vault.updateEntry(id, { password: 'neu' })).rejects.toThrow(/EPERM.*#vault\.saveFailed/);
    expect(passwordOf(vault, id)).toBe('alt');
    expect((await fs.readFile(join(dir, 'vault.kdbx'))).equals(before)).toBe(true);
    expect(await fs.readdir(dir)).toEqual(['vault.kdbx']);
  });
});
