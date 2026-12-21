import type { SshKeyUpdateRequest, VaultEntrySummary } from '@ssh-central/ipc-contracts';

export interface KeyEditInput {
  title: string;
  privateKey: string;
  newPassphrase: string;
  isPassphraseRemoved: boolean;
}

/**
 * Baut den Update-Request fuer einen Key-Eintrag. Reine Logik, damit die Regeln
 * "leer = beibehalten" und "Passphrase entfernen" ohne React-Harness testbar sind.
 * `notes` wird bewusst nicht gesetzt (undefined = vorhandener Kommentar bleibt erhalten).
 */
export function buildKeyUpdateRequest(entry: VaultEntrySummary, input: KeyEditInput): SshKeyUpdateRequest {
  const request: SshKeyUpdateRequest = {
    id: entry.id,
    title: input.title.trim(),
  };
  const privateKey = input.privateKey.trim();
  if (privateKey) {
    request.privateKey = privateKey;
  }
  if (input.isPassphraseRemoved) {
    request.passphrase = null;
  } else if (input.newPassphrase) {
    request.passphrase = input.newPassphrase;
  }
  return request;
}

/** Kurzbeschreibung eines Key-Eintrags fuer Listen (Fingerprint bevorzugt, sonst Keytyp). */
export function formatKeySummary(entry: VaultEntrySummary): string {
  return entry.fingerprint || entry.keyType || '';
}
