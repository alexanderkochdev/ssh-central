/**
 * Host-Metadaten. Sie liegen als eigene Eintraege im Vault und reisen mit der .kdbx. Passwoerter und
 * Keys stehen NIE im Host, sondern in den referenzierten Vault-Eintraegen.
 */

export type AuthMethod = 'password' | 'key';

export interface HostSecretRefs {
  /** Referenz auf Vault-Eintrag mit Benutzername/Passwort (optional). */
  passwordRef?: string;
  /** Referenz auf Vault-Eintrag mit Private Key (optional). */
  keyRef?: string;
  /** Referenz auf Vault-Eintrag mit Key-Passphrase (optional). */
  keyPassphraseRef?: string;
}

/** SFTP-Startmodus eines Hosts (Initialverzeichnis beim Verbinden). */
export type SftpStartMode = 'ask' | 'home' | 'last';

/** Ein SFTP-Lesezeichen: schneller Einstieg an einen oft genutzten Ort. */
export interface SftpBookmark {
  /** Kurzer, eindeutiger Bezeichner (Slug) fuer das Lesezeichen. */
  slug: string;
  /** Anzeigename. */
  label: string;
  /** Optionale Beschreibung. */
  description: string;
  /** Zielverzeichnis auf dem Server. */
  path: string;
}

export interface Host {
  /** UUID (stabil, dient als Vault-Eintrags-ID). */
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: AuthMethod;
  /** Referenzen auf Geheimnisse im Vault - niemals Klartext. */
  secrets: HostSecretRefs;
  tags: string[];
  /** Gespeicherter Host-Key-Fingerprint (TOFU). */
  fingerprint?: string;
  notes?: string;
  /** SFTP-Lesezeichen (schneller Einstieg an oft genutzte Orte). */
  sftpBookmarks?: SftpBookmark[];
  /** Zuletzt verwendetes SFTP-Verzeichnis (automatisch gepflegt, nur auf diesem Geraet). */
  lastSftpDir?: string;
  /** SFTP-Startmodus beim Verbinden (Default 'ask' = nachfragen). */
  sftpStartMode?: SftpStartMode;
  createdAt: number;
  updatedAt: number;
}

export interface HostUpsertRequest {
  /** Ohne id = neu, mit id = update. */
  host: Omit<Host, 'id' | 'createdAt' | 'updatedAt' | 'secrets'> & { id?: string };
  /**
   * Transiente Secrets fuer diese Speicherung. Sie werden im Main-Process in den
   * (entsperrten) Vault geschrieben und NIE am Host gespeichert oder an den Renderer
   * zurueckgegeben. Fehlt ein Feld, bleibt die bestehende Referenz erhalten.
   */
  secrets?: HostSecretInput;
  /** Verwirft den gespeicherten Host-Key-Fingerprint; der naechste Connect merkt sich den neuen. */
  resetHostKey?: boolean;
}

/** Vom User eingegebene Secrets - nur fuer die Dauer dieser Operation relevant. */
export interface HostSecretInput {
  /** Benutzername/Passwort (bei password-Auth). */
  userName?: string;
  password?: string;
  /** Titel eines neuen Passwort-Eintrags in der App-Sprache. */
  passwordTitle?: string;
  /** Private-Key-Inhalt (bei key-Auth). */
  privateKey?: string;
  keyPassphrase?: string;
  /** Referenz auf einen bereits im Vault existierenden Key-Eintrag (aus Keychain). */
  keyRef?: string;
  /** Referenz auf einen bereits existierenden Passwort-Eintrag. */
  passwordRef?: string;
}

export interface HostDeleteRequest {
  id: string;
}
