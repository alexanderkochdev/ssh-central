import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));

import { app } from 'electron';
import { generateSshKey, importSshKey } from '@ssh-central/vault';
import type { Host } from '@ssh-central/ipc-contracts';
import { VaultService } from '../src/main/services/vault-service.js';
import { resolveConnectionConfig } from '../src/main/services/credential-resolver.js';
import { utils } from 'ssh2';
import { CHEAP_VAULT } from './helpers/cheap-kdf.js';

const PW = 'pw-1234567890';

/** lock() setzt den Vault-Zustand asynchron (exists()-Check); kurz warten. */
function waitForLock(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

let dir: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ssh-vault-service-'));
  vi.mocked(app.getPath).mockReturnValue(dir);
});

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

describe('VaultService', () => {
  it('ohne Testoptionen (wie in der App) entsteht ein Tresor mit den vollen KDF-Werten', async () => {
    const service = new VaultService();
    await service.create('main', PW);
    // 256 MiB als UInt64 (Feld "M") im unverschluesselten Dateikopf.
    const memory = Buffer.concat([
      Buffer.from([0x05, 1, 0, 0, 0]),
      Buffer.from('M'),
      Buffer.from([8, 0, 0, 0]),
      Buffer.from([0, 0, 0, 0x10, 0, 0, 0, 0]),
    ]);
    expect((await readFile(join(dir!, 'vaults', 'main.kdbx'))).includes(memory)).toBe(true);
    expect(await service.strengthenKdf()).toBe('unchanged');
  }, 30_000);

  it('create legt einen entsperrten Vault an und status meldet unlocked', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    const status = await service.status();
    expect(status.exists).toBe(true);
    expect(status.status).toBe('unlocked');
    expect(status.fileName).toBe('main.kdbx');
  });

  it('lock/unlock wechselt den Status', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    service.lock();
    await waitForLock();
    expect((await service.status()).status).toBe('locked');

    await service.unlock(PW);
    expect((await service.status()).status).toBe('unlocked');
  });

  it('unlock mit falschem Passwort wirft', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);
    service.lock();
    await waitForLock();

    await expect(service.unlock('falsches-passwort')).rejects.toThrow();
  });

  it('listVaults listet existierende und aktive Vaults', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    const meta = await service.listVaults();
    expect(meta.some((v) => v.name === 'main' && v.exists && v.active)).toBe(true);
  });

  it('switchVault auf eine nicht existierende Datenbank meldet no-vault', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    const status = await service.switchVault('other');
    expect(status.exists).toBe(false);
    expect(status.status).toBe('no-vault');
  });

  it('switchVault sperrt die bisherige Datenbank', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);
    const previous = service.underlying;
    await service.switchVault('other');
    expect(previous.isUnlocked).toBe(false);
  });

  it('create mit vergebenem Namen laesst Datei und aktive Datenbank unberuehrt', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);
    await service.createEntry({ title: 'wichtig' });
    await service.create('second', PW);

    await expect(service.create('main', PW)).rejects.toThrow(/existiert bereits/);
    expect((await service.listVaults()).find((vault) => vault.active)?.name).toBe('second');
    await service.switchVault('main');
    await service.unlock(PW);
    expect(service.listEntries()).toHaveLength(1);
  });

  it('changeMasterPassword erlaubt anschliessendes Unlock mit dem neuen Passwort', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);
    await service.changeMasterPassword(PW, 'pw-neu-9876543210');

    service.lock();
    await waitForLock();
    await service.unlock('pw-neu-9876543210');
    expect((await service.status()).status).toBe('unlocked');
  });

  it('createEntry/updateEntry/deleteEntry bilden einen Lebenszyklus', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    const id = await service.createEntry({ title: 'Server', userName: 'root' });
    expect(service.listEntries()).toHaveLength(1);
    expect(service.listEntries()[0]!.title).toBe('Server');

    await service.updateEntry(id, { title: 'Server (prod)' });
    expect(service.listEntries()[0]!.title).toBe('Server (prod)');

    await service.deleteEntry(id);
    expect(service.listEntries()).toHaveLength(0);
  });

  it('generateKey speichert einen SSH-Key und liefert den oeffentlichen Teil', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    const key = await service.generateKey({ keyType: 'ed25519', comment: 'dev' });
    expect(key.keyType).toBe('ssh-ed25519');
    expect(key.publicSsh).toContain('ssh-ed25519');
    expect(key.fingerprint).toMatch(/^SHA256:/);

    const summary = service.listEntries()[0]!;
    expect(summary.hasKeyData).toBe(true);
    expect(summary.fingerprint).toBe(key.fingerprint);
  });

  it('importKey importiert einen generierten Key', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    const info = generateSshKey('rsa', 'work');
    const imported = await service.importKey({ privateKey: info.privateKey, title: 'Imported' });
    expect(imported.keyType).toBe('ssh-rsa');
    expect(imported.publicPem).toBe(info.publicPem);
    expect(imported.fingerprint).toBe(info.fingerprint);
  });

  it('updateKey aendert Name/Notizen und berechnet Public Key + Fingerprint neu', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    const first = generateSshKey('ed25519', 'first');
    const second = generateSshKey('ed25519', 'second');
    const created = await service.importKey({ privateKey: first.privateKey, title: 'Alt' });

    const updated = await service.updateKey({
      id: created.id,
      title: 'Neu',
      notes: 'Kommentar',
      privateKey: second.privateKey,
    });

    expect(updated.id).toBe(created.id);
    expect(updated.fingerprint).toBe(second.fingerprint);
    expect(updated.fingerprint).not.toBe(created.fingerprint);
    expect(updated.publicSsh).toContain(second.publicSsh.split(' ')[1]!);

    const summary = service.listEntries()[0]!;
    expect(summary.id).toBe(created.id);
    expect(summary.title).toBe('Neu');
    expect(summary.notes).toBe('Kommentar');
    expect(summary.fingerprint).toBe(second.fingerprint);
    expect(summary.publicKey).toBe(updated.publicSsh);
  });

  it('updateKey: Host-Referenz ueber die Eintrags-ID bleibt gueltig', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    const first = generateSshKey('ed25519', 'first');
    const second = generateSshKey('ed25519', 'second');
    const created = await service.importKey({ privateKey: first.privateKey, title: 'Deploy-Key' });

    await service.updateKey({ id: created.id, title: 'Deploy-Key (neu)', privateKey: second.privateKey });

    const host: Host = {
      id: 'host-1',
      name: 'Prod',
      host: 'example.test',
      port: 22,
      username: 'deploy',
      authMethod: 'key',
      secrets: { keyRef: created.id },
      tags: [],
      createdAt: 0,
      updatedAt: 0,
    };

    const rawVault = service.underlying;
    const config = resolveConnectionConfig(host, rawVault);
    expect(config.privateKey).toBe(second.privateKey);
  });

  it('updateKey setzt und entfernt die Passphrase (Validierung mit neuer Passphrase)', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    // ecdsa statt ed25519: ssh2 serialisiert etwa jeden 256. ed25519-Key fehlerhaft.
    const encryptedKey = utils.generateKeyPairSync('ecdsa', {
      bits: 256,
      format: 'new',
      passphrase: 'alt',
      cipher: 'aes256-gcm@openssh.com',
      comment: 'enc',
    }).private;
    const created = await service.importKey({
      privateKey: encryptedKey,
      passphrase: 'alt',
      title: 'Encrypted',
    });
    expect(service.listEntries()[0]!.hasPassphrase).toBe(true);

    const rawVault = service.underlying;

    // Passphrase allein aendern passt nicht mehr zum verschluesselten Key -> Fehler.
    await expect(service.updateKey({ id: created.id, passphrase: 'neu' })).rejects.toThrow(/Passphrase/);
    expect(rawVault.getSecret(created.id, 'password')).toBe('alt');

    // Passphrase entfernen bei weiterhin verschluesseltem Key -> Validierungsfehler.
    await expect(service.updateKey({ id: created.id, passphrase: null })).rejects.toThrow(/Passphrase/);
    expect(rawVault.getSecret(created.id, 'password')).toBe('alt');

    // Neu verschluesselter Key mit neuer Passphrase -> beides wird uebernommen.
    const reencrypted = utils.generateKeyPairSync('ecdsa', {
      bits: 256,
      format: 'new',
      passphrase: 'neu',
      cipher: 'aes256-gcm@openssh.com',
      comment: 'enc2',
    }).private;
    const updated = await service.updateKey({ id: created.id, privateKey: reencrypted, passphrase: 'neu' });
    expect(updated.fingerprint).not.toBe(created.fingerprint);
    expect(rawVault.getSecret(created.id, 'password')).toBe('neu');
    expect(rawVault.getSecret(created.id, 'keyData')).toBe(reencrypted);

    // Unverschluesselten Key einsetzen und Passphrase entfernen -> Feld ist weg.
    const plain = importSshKey(generateSshKey('ed25519').privateKey);
    await service.updateKey({ id: created.id, privateKey: plain.privateKey, passphrase: null });
    expect(rawVault.getSecret(created.id, 'password')).toBeUndefined();
    expect(service.listEntries()[0]!.hasPassphrase).toBe(false);
    expect(service.listEntries()[0]!.fingerprint).toBe(plain.fingerprint);
  }, 30_000);

  it('updateKey lehnt Muell-Key ab und laesst den Eintrag unveraendert', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);
    const info = generateSshKey('ed25519', 'keep');
    const created = await service.importKey({ privateKey: info.privateKey, title: 'Keep' });

    await expect(
      service.updateKey({ id: created.id, title: 'Kaputt', privateKey: 'kein gueltiger key' }),
    ).rejects.toThrow(/OpenSSH/);

    const summary = service.listEntries()[0]!;
    expect(summary.title).toBe('Keep');
    expect(summary.fingerprint).toBe(info.fingerprint);
    expect(service.getEntryPrivateKey(created.id)).toBe(info.privateKey);
  });

  it('getEntryPrivateKey liefert den privaten Key eines Eintrags', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);
    const info = generateSshKey('ed25519');
    const created = await service.importKey({ privateKey: info.privateKey, title: 'Copy' });

    expect(service.getEntryPrivateKey(created.id)).toBe(info.privateKey);
    expect(service.getEntryPrivateKey('does-not-exist')).toBeUndefined();
  });

  it('updateKey/getEntryPrivateKey lehnen ungueltige IPC-Eingaben ab', async () => {
    const service = new VaultService(CHEAP_VAULT);
    await service.create('main', PW);

    await expect(service.updateKey(null as never)).rejects.toThrow(/Ungueltige Anfrage/);
    await expect(service.updateKey({ id: 42 } as never)).rejects.toThrow(/Eintrags-ID/);
    await expect(service.updateKey({ id: 'x'.repeat(201) } as never)).rejects.toThrow(/Eintrags-ID/);
    await expect(service.updateKey({ id: 'k1', privateKey: 123 } as never)).rejects.toThrow(/Ungueltiges Feld/);
    await expect(service.updateKey({ id: 'k1', passphrase: 123 } as never)).rejects.toThrow(/Passphrase/);
    expect(() => service.getEntryPrivateKey('')).toThrow(/Eintrags-ID/);
    expect(() => service.getEntryPrivateKey(null as never)).toThrow(/Eintrags-ID/);
  });
});
