import type { VaultSettingsValues } from '@ssh-central/ipc-contracts';
import type { KdbxVault } from '@ssh-central/vault';
import type { VaultSettingsStorage } from './vault-settings.js';

/**
 * KDBX-gestützte VaultSettings-Persistenz.
 *
 * Liest/schreibt die App-VaultSettings über `KdbxVault.readSettings/writeSettings`
 * (dedizierter "SSH Central/Settings"-Eintrag in der .kdbx). Jede Vault-Datei ist damit
 * eine vollständige, portable Einheit - die Settings reisen mit dem Vault.
 *
 * Hinweis: Erfordert einen entsperrten Vault (KdbxVault wirft sonst VaultError).
 */
export class KdbxVaultSettingsStorage implements VaultSettingsStorage {
  /** `activeVault` liefert bei jedem Zugriff den AKTIVEN Tresor (er wechselt mit der Datenbank). */
  constructor(private readonly activeVault: () => KdbxVault) {}

  async loadSettings(): Promise<Partial<VaultSettingsValues>> {
    const raw = await this.activeVault().readSettings();
    return (raw ?? {}) as Partial<VaultSettingsValues>;
  }

  async saveSettings(change: (stored: Partial<VaultSettingsValues>) => VaultSettingsValues): Promise<void> {
    await this.activeVault().writeSettings((stored) => ({ ...change((stored ?? {}) as Partial<VaultSettingsValues>) }));
  }
}
