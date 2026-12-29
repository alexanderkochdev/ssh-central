import {
  VAULT_SETTINGS_DEFAULTS,
  VAULT_SETTINGS_DEFINITIONS,
  sanitizeFileOpeners,
  sanitizeListOrder,
  type SettingDefinition,
  type VaultSettingsPatch,
  type VaultSettingsValues,
} from '@ssh-central/ipc-contracts';
import { SettingsProvider } from './settings-provider.js';

/**
 * Abstraktion des Vault-Settings-Speichers, damit `VaultSettings` sauber vom
 * `KdbxVault` entkoppelt ist (testbar, ohne die .kdbx-Datei anzufassen).
 * Die konkrete Implementierung liest/schreibt den KDBX-Eintrag "SSH Central/Settings".
 */
export interface VaultSettingsStorage {
  loadSettings(): Promise<Partial<VaultSettingsValues>>;
  /** `change` erhaelt den gespeicherten Stand inklusive der Aenderungen anderer Geraete. */
  saveSettings(change: (stored: Partial<VaultSettingsValues>) => VaultSettingsValues): Promise<void>;
}

/**
 * Pro-Vault-Settings (Auto-Lock, SFTP-Parallelität, Datei-Openers).
 *
 * Liegen IN der .kdbx - jede Vault-Datei ist damit eine vollständige, portable Einheit.
 * Die eigentliche KDBX-Persistenz ist über `VaultSettingsStorage` injiziert; diese
 * Klasse kümmert sich nur um Validierung, Defaults und den In-Memory-Stand.
 */
export class VaultSettings extends SettingsProvider<VaultSettingsValues> {
  constructor(private readonly storage: VaultSettingsStorage) {
    super(VAULT_SETTINGS_DEFAULTS);
  }

  override definitions(): SettingDefinition[] {
    return VAULT_SETTINGS_DEFINITIONS;
  }

  /** `fileOpeners` und `listOrder` stehen nicht im Schema (kein Feld im Dialog) und werden hier validiert. */
  protected override sanitize(patch: VaultSettingsPatch, base: VaultSettingsValues): VaultSettingsValues {
    const { fileOpeners, listOrder, ...schemaPatch } = patch;
    return {
      ...super.sanitize(schemaPatch, base),
      fileOpeners: sanitizeFileOpeners(base.fileOpeners, fileOpeners),
      listOrder: sanitizeListOrder(base.listOrder, listOrder),
    };
  }

  override async load(): Promise<void> {
    try {
      const raw = await this.storage.loadSettings();
      // Basis sind die Defaults, nicht der Stand der zuvor geoeffneten Datenbank.
      this.value = this.fromStored(raw);
    } catch {
      // Vault-Eintrag fehlt oder ist beschädigt -> Defaults.
      this.value = { ...VAULT_SETTINGS_DEFAULTS };
    }
  }

  override async save(): Promise<void> {
    await this.storage.saveSettings(() => this.value);
  }

  /**
   * Wendet `patch` auf den Stand aus der Datei an, nicht auf den vom Entsperren: ein anderes Geraet kann ihn
   * inzwischen geaendert haben. Schlaegt das Speichern fehl, bleibt der bisherige Stand gueltig.
   */
  override async update(patch: VaultSettingsPatch): Promise<VaultSettingsValues> {
    let next = this.value;
    await this.storage.saveSettings((stored) => (next = this.sanitize(patch, this.fromStored(stored))));
    this.value = next;
    return this.get();
  }

  private fromStored(stored: Partial<VaultSettingsValues>): VaultSettingsValues {
    return this.sanitize(stored, { ...VAULT_SETTINGS_DEFAULTS });
  }
}
