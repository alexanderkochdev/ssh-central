import * as kdbxweb from 'kdbxweb';
import { VaultError } from './types.js';
import { withErrorCode } from '@ssh-central/ipc-contracts';

let registered = false;

/**
 * Laedt das native Argon2-Modul (Prebuilt-Binary der C-Referenzimplementierung).
 *
 * WICHTIG: NUR hier lazy (dynamisch) laden, NICHT beim Modul-Load. Ein natives Modul, das beim
 * Top-Level-require scheitert, wuerde sonst den gesamten Electron-Main-Process beim Start crashen.
 */
async function loadArgon2(): Promise<typeof import('argon2')> {
  try {
    return await import('argon2');
  } catch (error) {
    throw new VaultError(
      withErrorCode(
        'Die Verschlüsselungskomponente (Argon2) konnte nicht geladen werden. Der Tresor ist unverändert. ' +
          'Bitte SSH Central neu installieren; Details stehen im Protokoll der App.',
        'vault.encryptionUnavailable',
      ),
      { cause: error },
    );
  }
}

/**
 * Registriert Argon2 bei kdbxweb. Ohne Registrierung schlaegt das Oeffnen und Speichern eines
 * Argon2-Vaults fehl ("argon2 not implemented"). `type` (0 = Argon2d, 2 = Argon2id) und `version`
 * (0x10/0x13) haben in kdbxweb und `argon2` dieselben Werte.
 */
export async function registerArgon2(): Promise<void> {
  if (registered) {
    return;
  }
  const { hash } = await loadArgon2();

  kdbxweb.CryptoEngine.setArgon2Impl(async (password, salt, memory, iterations, length, parallelism, type, version) => {
    const raw = await hash(Buffer.from(password), {
      raw: true,
      memoryCost: memory,
      timeCost: iterations,
      hashLength: length,
      parallelism,
      type,
      version,
      salt: Buffer.from(salt),
    });
    return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  });
  registered = true;
}
