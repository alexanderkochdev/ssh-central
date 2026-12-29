import type { SshKeyType } from '@ssh-central/ipc-contracts';

/** Eigennamen der Verfahren, in jeder Sprache gleich. */
export const SSH_KEY_TYPE_NAMES: Record<SshKeyType, string> = { ed25519: 'Ed25519', rsa: 'RSA' };
