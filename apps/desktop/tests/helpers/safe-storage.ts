/** Umkehrbarer Keystore-Ersatz, dessen Ausgabe den Klartext nicht enthaelt. */
export function fakeSafeStorage(overrides: Record<string, unknown> = {}): Electron.SafeStorage {
  const flip = (data: Buffer): Buffer => Buffer.from(data.map((byte) => byte ^ 0xff));
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => flip(Buffer.from(value, 'utf8')),
    decryptString: (data: Buffer) => flip(data).toString('utf8'),
    ...overrides,
  } as unknown as Electron.SafeStorage;
}
