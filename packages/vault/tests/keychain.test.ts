import { describe, it, expect } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { utils } from 'ssh2';
import { generateSshKey, importSshKey, validateSshKey } from '../src/keychain.js';
import { VaultError } from '../src/types.js';

const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]+={0,2}$/;
const PASSPHRASE = 'key-passphrase-123';

/** Erzeugt einen passphrase-geschuetzten OpenSSH-Key (Format "new"). */
function makeEncryptedKey(passphrase: string): string {
  // ecdsa statt ed25519: ssh2 serialisiert etwa jeden 256. ed25519-Key fehlerhaft.
  return utils.generateKeyPairSync('ecdsa', {
    bits: 256,
    format: 'new',
    passphrase,
    cipher: 'aes256-gcm@openssh.com',
    comment: 'encrypted',
  }).private;
}

/** Erzeugt einen klassischen PEM-RSA-Key (PKCS#1). */
function makePemKey(): string {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;
}

describe('keychain', () => {
  describe('generateSshKey', () => {
    it('erzeugt einen ed25519-Schluessel mit Fingerprint und Public Key', () => {
      const key = generateSshKey('ed25519', 'test-comment');
      expect(key.privateKey).toContain('OPENSSH PRIVATE KEY');
      expect(key.keyType).toBe('ssh-ed25519');
      expect(key.publicSsh.startsWith('ssh-ed25519 ')).toBe(true);
      expect(key.publicSsh).toContain('test-comment');
      expect(key.fingerprint).toMatch(FINGERPRINT_RE);
      expect(key.publicPem).toContain('PUBLIC KEY');
    });

    it('erzeugt einen RSA-Schluessel mit korrektem Keytyp', () => {
      const key = generateSshKey('rsa');
      expect(key.keyType).toBe('ssh-rsa');
      expect(key.publicSsh.startsWith('ssh-rsa ')).toBe(true);
      expect(key.fingerprint).toMatch(FINGERPRINT_RE);
    });

    it('nutzt den Standard-Kommentar ssh-central', () => {
      const key = generateSshKey('ed25519');
      expect(key.comment).toBe('ssh-central');
    });

    it('erzeugt auch bei ssh2-Ed25519-Serialsierungs-Bug (Fuehrungs-Null-Byte) immer einen gueltigen Key', () => {
      // ssh2 entfernt gelegentlich (~1/256) ein echtes Byte, wenn der ed25519-Public-Key
      // mit 0x00 beginnt -> parseKey wuerde scheitern. generateSshKey retried dann.
      // 400 Durchlaeufe decken den Fehlerfall statistisch sicher ab.
      for (let i = 0; i < 400; i++) {
        const key = generateSshKey('ed25519');
        expect(key.keyType).toBe('ssh-ed25519');
        expect(key.fingerprint).toMatch(FINGERPRINT_RE);
      }
    });
  });

  describe('importSshKey', () => {
    it('akzeptiert einen generierten Private Key (Round-Trip)', () => {
      const generated = generateSshKey('ed25519', 'import-me');
      const imported = importSshKey(generated.privateKey, undefined, 'import-me');
      expect(imported.fingerprint).toBe(generated.fingerprint);
      expect(imported.keyType).toBe(generated.keyType);
    });

    it('verwirft einen ungueltigen Private Key mit VaultError', () => {
      expect(() => importSshKey('das ist kein key', undefined)).toThrow(VaultError);
      expect(() => importSshKey('', undefined)).toThrow(VaultError);
    });
  });

  describe('validateSshKey', () => {
    it('akzeptiert einen OpenSSH-Key und liefert Public Key + Fingerprint', () => {
      const generated = generateSshKey('ed25519', 'validate-me');
      const result = validateSshKey(generated.privateKey);
      expect(result.isValid).toBe(true);
      if (!result.isValid) return;
      expect(result.info.keyType).toBe('ssh-ed25519');
      expect(result.info.fingerprint).toBe(generated.fingerprint);
      expect(result.info.publicSsh).toBe(generated.publicSsh);
    });

    it('akzeptiert einen klassischen PEM-Key (PKCS#1)', () => {
      const result = validateSshKey(makePemKey());
      expect(result.isValid).toBe(true);
      if (!result.isValid) return;
      expect(result.info.keyType).toBe('ssh-rsa');
      expect(result.info.fingerprint).toMatch(FINGERPRINT_RE);
      expect(result.info.publicSsh.startsWith('ssh-rsa ')).toBe(true);
    });

    it('akzeptiert einen verschluesselten OpenSSH-Key mit richtiger Passphrase', () => {
      const privateKey = makeEncryptedKey(PASSPHRASE);
      const result = validateSshKey(privateKey, PASSPHRASE);
      expect(result.isValid).toBe(true);
      if (!result.isValid) return;
      expect(result.info.keyType).toBe('ecdsa-sha2-nistp256');
      expect(result.info.fingerprint).toMatch(FINGERPRINT_RE);
    }, 30_000);

    it('lehnt einen verschluesselten Key mit falscher Passphrase ab', () => {
      const privateKey = makeEncryptedKey(PASSPHRASE);
      const result = validateSshKey(privateKey, 'falsche-passphrase');
      expect(result.isValid).toBe(false);
      if (result.isValid) return;
      expect(result.error).toContain('Passphrase');
      expect(result.error).not.toContain('BEGIN');
    }, 30_000);

    it('verlangt bei verschluesseltem Key eine Passphrase', () => {
      const result = validateSshKey(makeEncryptedKey(PASSPHRASE));
      expect(result.isValid).toBe(false);
      if (result.isValid) return;
      expect(result.error).toContain('Passphrase');
    }, 30_000);

    it('lehnt Muell-Eingaben mit verstaendlicher Meldung ab (ohne Key-Inhalt im Text)', () => {
      const garbage = 'das ist kein ssh key -----BEGIN FAKE-----';
      const result = validateSshKey(garbage);
      expect(result.isValid).toBe(false);
      if (result.isValid) return;
      expect(result.error).toContain('OpenSSH');
      expect(result.error).not.toContain('FAKE');

      expect(validateSshKey('').isValid).toBe(false);
      expect(validateSshKey('   \n  ').isValid).toBe(false);
    });

    it('ueberschreibt den Kommentar des Public Keys, wenn einer angegeben ist', () => {
      const generated = generateSshKey('ed25519', 'alt');
      const result = validateSshKey(generated.privateKey, undefined, 'neu');
      expect(result.isValid).toBe(true);
      if (!result.isValid) return;
      expect(result.info.publicSsh.endsWith(' neu')).toBe(true);
      expect(result.info.comment).toBe('neu');
    });
  });
});
