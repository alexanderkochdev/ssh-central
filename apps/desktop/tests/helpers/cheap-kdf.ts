import type { KdbxVaultOptions } from '@ssh-central/vault';

/** Billige KDF-Werte fuer Tests (die echten kosten je Ableitung rund eine halbe Sekunde). */
export const CHEAP_VAULT: KdbxVaultOptions = {
  testOnlyKdfTarget: { memoryBytes: 2 * 1024 * 1024, iterations: 3, parallelism: 2 },
};

/** Schreibt Tresore wie die App bis 1.6.1-dev.106 (Standardwerte von kdbxweb). */
export const OLD_VAULT: KdbxVaultOptions = {
  testOnlyKdfTarget: { memoryBytes: 1024 * 1024, iterations: 2, parallelism: 1 },
};
