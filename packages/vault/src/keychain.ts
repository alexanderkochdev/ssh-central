import { utils } from 'ssh2';
import { createHash } from 'node:crypto';
import { VaultError } from './types.js';
import { withErrorCode } from '@ssh-central/ipc-contracts';

export type SshKeyType = 'ed25519' | 'rsa';

export interface SshKeyInfo {
  /** Private-Key-Inhalt (PEM/OpenSSH) - NUR im Main-Process. */
  privateKey: string;
  /** public key in authorized_keys-Format ("ssh-ed25519 AAAA... comment"). */
  publicSsh: string;
  /** public key als PEM. */
  publicPem: string;
  /** Fingerprint "SHA256:..." des Public Keys. */
  fingerprint: string;
  /** ssh2-Keytyp, z.B. "ssh-ed25519" oder "ssh-rsa". */
  keyType: string;
  comment?: string;
}

/** Ergebnis der Validierung eines privaten SSH-Key-Texts. */
export type SshKeyValidationResult = { isValid: true; info: SshKeyInfo } | { isValid: false; error: string };

const INVALID_KEY_MESSAGE = withErrorCode(
  'Ungueltiger SSH-Private-Key. Erwartet wird ein OpenSSH- oder PEM-Format.',
  'key.invalid',
);
const PASSPHRASE_MISSING_MESSAGE = withErrorCode(
  'Der private Key ist mit einer Passphrase geschuetzt. Bitte die Passphrase angeben.',
  'key.passphraseMissing',
);
const PASSPHRASE_WRONG_MESSAGE = withErrorCode(
  'Der private Key konnte nicht entschluesselt werden. Passphrase und Format pruefen.',
  'key.passphraseWrong',
);

/**
 * SSH-Keychain: erzeugt, importiert und analysiert SSH-Schluesselpaare.
 * Laeuft ausschliesslich im Main-Process; der Private Key wird hier NICHT geloggt
 * und nur verschluesselt (ueber den KDBX-Vault) persistiert.
 */
export function generateSshKey(type: SshKeyType, comment = 'ssh-central'): SshKeyInfo {
  // ssh2 erwartet den kurzen Algorithmusnamen ("rsa"/"ed25519"), nicht den
  // OpenSSH-Typstring ("ssh-ed25519"); RSA benoetigt zudem die Bitlaenge.
  const algo = type === 'rsa' ? 'rsa' : 'ed25519';
  const opts = type === 'rsa' ? { bits: 2048, comment } : { comment };
  // ssh2-Bug (ed25519): beginnt der generierte Public-Key zufaellig mit Byte 0x00
  // (~1/256), entfernt ssh2 beim Serialisieren ein echtes Key-Byte -> der eigene
  // parseKey scheitert. Darum erzeugen wir mit Retry, bis ein gueltiger Key da ist.
  for (let attempt = 0; attempt < 8; attempt++) {
    const pair = utils.generateKeyPairSync(algo as never, opts as never);
    const result = validateSshKey(pair.private, undefined, comment);
    if (result.isValid) {
      return result.info;
    }
    // ssh2-Fehlerfall: naechster Versuch (bei 8 Versuchen < 1e-19 Ausfallwahrscheinlichkeit).
  }
  throw new VaultError(withErrorCode('SSH-Schluessel konnte nicht erzeugt werden.', 'key.generateFailed'));
}

/** Importiert einen vorhandenen Private Key (OpenSSH/PEM) und validiert ihn. */
export function importSshKey(privateKey: string, passphrase?: string, comment?: string): SshKeyInfo {
  const result = validateSshKey(privateKey, passphrase, comment);
  if (!result.isValid) {
    throw new VaultError(result.error);
  }
  return result.info;
}

/**
 * Validiert einen privaten SSH-Key-Text (OpenSSH- oder PEM-Format) reine Funktion:
 * kein Zustand, keine Seiteneffekte. Ist eine Passphrase angegeben, muss der Key damit
 * entschluesselbar sein. Fehlermeldungen enthalten niemals Teile des Keys.
 */
export function validateSshKey(privateKey: string, passphrase?: string, comment?: string): SshKeyValidationResult {
  if (privateKey.trim().length === 0) {
    return { isValid: false, error: withErrorCode('Es wurde kein privater SSH-Key angegeben.', 'key.missing') };
  }
  const effectivePassphrase = passphrase && passphrase.length > 0 ? passphrase : undefined;

  let parsed: ReturnType<typeof utils.parseKey>;
  try {
    parsed = utils.parseKey(privateKey, effectivePassphrase);
  } catch {
    return { isValid: false, error: INVALID_KEY_MESSAGE };
  }
  if (parsed instanceof Error) {
    return { isValid: false, error: describeParseError(parsed, effectivePassphrase) };
  }

  const publicSshBuffer = parsed.getPublicSSH();
  const fingerprint = 'SHA256:' + createHash('sha256').update(publicSshBuffer).digest('base64');

  // Lesbares authorized_keys-Format: "<typ> <base64(blob)> <kommentar>".
  const effectiveComment = comment ?? parsed.comment;
  const base = `${parsed.type} ${publicSshBuffer.toString('base64')}`;
  const publicSsh = effectiveComment ? `${base} ${effectiveComment}` : base;

  return {
    isValid: true,
    info: {
      privateKey,
      publicSsh,
      publicPem: parsed.getPublicPEM(),
      fingerprint,
      keyType: parsed.type,
      comment: effectiveComment || undefined,
    },
  };
}

/** Uebersetzt einen ssh2-Parse-Fehler in eine verstaendliche Meldung (ohne Key-Inhalt). */
function describeParseError(error: Error, passphrase: string | undefined): string {
  if (/no passphrase given/i.test(error.message)) {
    return PASSPHRASE_MISSING_MESSAGE;
  }
  if (passphrase !== undefined) {
    return PASSPHRASE_WRONG_MESSAGE;
  }
  return INVALID_KEY_MESSAGE;
}
