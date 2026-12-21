import { describe, it, expect } from 'vitest';
import type { VaultEntrySummary } from '@ssh-central/ipc-contracts';
import { buildKeyUpdateRequest, formatKeySummary } from '../src/features/vault/key-edit.js';

const keyEntry: VaultEntrySummary = {
  id: 'key-1',
  title: 'Deploy Key',
  notes: 'alt',
  hasKeyData: true,
  hasPassphrase: true,
  publicKey: 'ssh-ed25519 AAAA test',
  fingerprint: 'SHA256:abc',
  keyType: 'ed25519',
};

describe('buildKeyUpdateRequest', () => {
  it('behaelt Key und Passphrase, wenn die Felder leer bleiben', () => {
    const request = buildKeyUpdateRequest(keyEntry, {
      title: '  Neuer Name  ',
      privateKey: '   ',
      newPassphrase: '',
      isPassphraseRemoved: false,
    });
    expect(request).toEqual({ id: 'key-1', title: 'Neuer Name' });
    expect('privateKey' in request).toBe(false);
    expect('passphrase' in request).toBe(false);
  });

  it('setzt notes nicht und erhaelt damit einen vorhandenen Kommentar', () => {
    const request = buildKeyUpdateRequest(keyEntry, {
      title: 'Deploy Key',
      privateKey: '',
      newPassphrase: '',
      isPassphraseRemoved: false,
    });
    expect('notes' in request).toBe(false);
    expect(request.notes).toBeUndefined();
  });

  it('ersetzt den privaten Key und setzt eine neue Passphrase', () => {
    const request = buildKeyUpdateRequest(keyEntry, {
      title: 'Deploy Key',
      privateKey: '  -----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----  ',
      newPassphrase: 'geheim',
      isPassphraseRemoved: false,
    });
    expect(request.privateKey).toBe('-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----');
    expect(request.passphrase).toBe('geheim');
  });

  it('entfernt die Passphrase, auch wenn parallel eine neue eingegeben wurde', () => {
    const request = buildKeyUpdateRequest(keyEntry, {
      title: 'Deploy Key',
      privateKey: '',
      newPassphrase: 'wird ignoriert',
      isPassphraseRemoved: true,
    });
    expect(request.passphrase).toBeNull();
    expect(request.privateKey).toBeUndefined();
  });
});

describe('formatKeySummary', () => {
  it('bevorzugt den Fingerprint und faellt auf den Keytyp zurueck', () => {
    expect(formatKeySummary(keyEntry)).toBe('SHA256:abc');
    expect(formatKeySummary({ ...keyEntry, fingerprint: undefined })).toBe('ed25519');
    expect(formatKeySummary({ id: 'x' })).toBe('');
  });
});
