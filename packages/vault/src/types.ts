/** Fachliche Typen des Vault-Pakets (unabhaengig von kdbxweb-Implementierungsdetails). */

export type VaultState = 'no-vault' | 'locked' | 'unlocked';

/** Felder eines gespeicherten Geheimnisses (entspricht KeePass-Standardfeldern). */
export interface SecretFields {
  userName?: string;
  /** Passwort bzw. Key-Passphrase. `null` entfernt das Feld beim Speichern. */
  password?: string | null;
  /** Private-Key-Inhalt (PEM). `null` entfernt das Feld beim Speichern. */
  keyData?: string | null;
  /** Optionaler Titel/Anzeigename des Eintrags. */
  title?: string;
  /** Optionaler Kommentar. */
  notes?: string;
}

export interface VaultEntry {
  /** UUID des Eintrags - wird als SecretRef / Host-Referenz verwendet. */
  id: string;
  fields: SecretFields;
  createdAt?: number;
  modifiedAt?: number;
}

export interface VaultErrorOptions {
  /** Menschenlesbare, nicht-sensitiv Meldung fuer die UI. */
  message: string;
}

/** Fehler, der als abgegrenzte Entitaet ueber IPC propagiert wird (keine internen Stacks mit Secrets). */
export class VaultError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'VaultError';
  }
}
