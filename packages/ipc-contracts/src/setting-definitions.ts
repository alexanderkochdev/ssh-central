/**
 * Gemeinsames, datengetriebenes Settings-Schema fuer SSH Central.
 *
 * EIN Schema, ZWEI Provider:
 * - `UserSettings`  -> geräteweit in %APPDATA%/@ssh-local (vor dem Unlock verfügbar)
 * - `VaultSettings` -> pro Vault in der .kdbx (portabel)
 *
 * Beide Provider validieren ueber dieselben `SettingDefinition`s und den gemeinsamen
 * Sanitizer. Das Schema ist bewusst erweiterbar (Phase 2): Hosts, Passwoerter und
 * SSH-Keys koennen als `SettingSection`-Baeume modelliert werden, die dieselbe
 * `SettingsRenderer`-Komponente rendert.
 */

import type { UpdateChannel } from './update.js';

export type SettingValue = string | number | boolean | string[];

export type SettingType =
  | 'select' // Einzelauswahl aus options
  | 'multiSelect' // Mehrfachauswahl aus options (string[])
  | 'boolean' // Schalter
  | 'string' // Freitext
  | 'number' // Zahl mit min/max/step
  | 'folder' // Ordner-Picker (native Electron IPC)
  | 'file' // Datei-Picker (native Electron IPC)
  | 'credential' // Verweis auf einen Vault-Secret-Eintrag (UUID) - Phase 2
  | 'secret'; // verschluesseltes Feld (im Vault als Secret-Feld) - Phase 2

export interface SettingOption {
  value: string;
  /** i18n-Key fuer die Option. */
  label: string;
}

export interface SettingDefinition {
  /** Eindeutiger, stabiler Key (wird als Property-Name im Values-Objekt verwendet). */
  key: string;
  type: SettingType;
  /** i18n-Key fuer den Titel (wird links als Text angezeigt). */
  label: string;
  /** i18n-Key fuer die Beschreibung (rechts neben dem Label als Info-Hover). */
  description?: string;
  default: SettingValue;
  options?: SettingOption[];
  /** Nur fuer type: 'number'. */
  min?: number;
  max?: number;
  step?: number;
  /** Liefert eine Fehlermeldung (i18n-Key) oder null, wenn der Wert gueltig ist. */
  validate?: (value: SettingValue) => string | null;
  /**
   * Bei ungueltigem Wert auf `default` zurueckfallen statt den bisherigen Wert zu behalten.
   * Standard: false (Sanitizer behaelt den bisherigen Wert).
   */
  fallbackToDefault?: boolean;
}

/** Abschnitt im Settings-Tree. Kann verschachtelte Abschnitte UND Settings enthalten. */
export interface SettingSection {
  id: string;
  /** i18n-Key fuer die Abschnittsueberschrift (einklappbar). */
  title: string;
  /** i18n-Key fuer die Abschnittsbeschreibung (optional). */
  description?: string;
  /** Verschachtelte Unterabschnitte (Tree). */
  sections?: SettingSection[];
  /** Settings direkt in diesem Abschnitt. */
  settings: SettingDefinition[];
}

// ------------------------------------------------------------------ User (geräteweit)

export interface UserSettingsValues {
  language: string;
  theme: 'dark' | 'light';
  terminalFontSize: number;
  showDebugLog: boolean;
  /** Ziel (Host/IP), das für die Latenz-Anzeige regulaer angepingt wird. */
  pingTarget: string;
  /** Hardware-Infoleiste (CPU/RAM/GPU/Disk/Netzwerk) unten im Hauptfenster anzeigen. */
  showSystemBar: boolean;
  /** Anzahl paralleler SFTP-Transfers gesamt. */
  sftpConcurrency: number;
  /** Standardprogramm zum Öffnen von Dateien. */
  defaultOpener: string;
  /** Obergrenze Upload in MB/s (0 = unbegrenzt). */
  maxUploadSpeed: number;
  /** Obergrenze Download in MB/s (0 = unbegrenzt). */
  maxDownloadSpeed: number;
  /** Update-Kanal (pro Gerät): stabile Releases oder Develop-Pre-Releases. */
  updateChannel: UpdateChannel;
}

export const USER_SETTINGS_DEFAULTS: UserSettingsValues = {
  language: 'de',
  theme: 'dark',
  terminalFontSize: 13,
  showDebugLog: false,
  pingTarget: '8.8.8.8',
  showSystemBar: true,
  sftpConcurrency: 3,
  defaultOpener: 'default',
  maxUploadSpeed: 0,
  maxDownloadSpeed: 0,
  updateChannel: 'stable',
};

export const USER_SETTINGS_DEFINITIONS: SettingDefinition[] = [
  {
    key: 'language',
    type: 'select',
    label: 'settings.language',
    description: 'settings.language.description',
    default: USER_SETTINGS_DEFAULTS.language,
    options: [
      { value: 'de', label: 'settings.language.de' },
      { value: 'en', label: 'settings.language.en' },
    ],
  },
  {
    key: 'theme',
    type: 'select',
    label: 'settings.theme',
    description: 'settings.theme.description',
    default: USER_SETTINGS_DEFAULTS.theme,
    options: [
      { value: 'dark', label: 'settings.dark' },
      { value: 'light', label: 'settings.light' },
    ],
  },
  {
    key: 'terminalFontSize',
    type: 'number',
    label: 'settings.terminalFontSize',
    description: 'settings.terminalFontSize.description',
    default: USER_SETTINGS_DEFAULTS.terminalFontSize,
    min: 8,
    max: 24,
    step: 1,
  },
  {
    key: 'showDebugLog',
    type: 'boolean',
    label: 'settings.showDebug',
    description: 'settings.showDebug.description',
    default: USER_SETTINGS_DEFAULTS.showDebugLog,
  },
  {
    key: 'pingTarget',
    type: 'string',
    label: 'settings.pingTarget',
    description: 'settings.pingTarget.description',
    default: USER_SETTINGS_DEFAULTS.pingTarget,
  },
  {
    key: 'showSystemBar',
    type: 'boolean',
    label: 'settings.showSystemBar',
    description: 'settings.showSystemBar.description',
    default: USER_SETTINGS_DEFAULTS.showSystemBar,
  },
  {
    key: 'sftpConcurrency',
    type: 'number',
    label: 'settings.sftpConcurrency',
    description: 'settings.sftpConcurrency.description',
    default: USER_SETTINGS_DEFAULTS.sftpConcurrency,
    min: 1,
    max: 16,
    step: 1,
  },
  {
    key: 'maxUploadSpeed',
    type: 'number',
    label: 'settings.maxUploadSpeed',
    description: 'settings.maxUploadSpeed.description',
    default: USER_SETTINGS_DEFAULTS.maxUploadSpeed,
    min: 0, // 0 = unbegrenzt
    max: 1000,
    step: 1,
  },
  {
    key: 'maxDownloadSpeed',
    type: 'number',
    label: 'settings.maxDownloadSpeed',
    description: 'settings.maxDownloadSpeed.description',
    default: USER_SETTINGS_DEFAULTS.maxDownloadSpeed,
    min: 0, // 0 = unbegrenzt
    max: 1000,
    step: 1,
  },
  {
    key: 'defaultOpener',
    type: 'select',
    label: 'settings.defaultOpener',
    description: 'settings.defaultOpener.description',
    default: USER_SETTINGS_DEFAULTS.defaultOpener,
    options: [
      { value: 'default', label: 'sftp.systemDefault' },
      { value: '__ask__', label: 'settings.alwaysAsk' },
    ],
  },
  {
    key: 'updateChannel',
    type: 'select',
    label: 'settings.updateChannel',
    description: 'settings.updateChannel.description',
    default: USER_SETTINGS_DEFAULTS.updateChannel,
    options: [
      { value: 'stable', label: 'settings.updateChannel.stable' },
      { value: 'dev', label: 'settings.updateChannel.dev' },
    ],
    validate: (value) => (value === 'stable' || value === 'dev' ? null : 'settings.updateChannel.invalid'),
    // Ungueltige Kanaele fallen verbindlich auf den Standard 'stable' zurueck.
    fallbackToDefault: true,
  },
];

// ------------------------------------------------------------------ Vault (pro Vault)

/** Listen, die der User per Drag & Drop anordnen kann. */
export type ListOrderKind = 'hosts' | 'passwords' | 'keys';

/** Eigene Reihenfolge je Liste als Eintrags-IDs. Eintraege ohne Position stehen am Ende. */
export type ListOrder = Record<ListOrderKind, string[]>;

export interface VaultSettingsValues {
  autoLockMinutes: number;
  /** Sekunden, nach denen ein kopiertes Vault-Passwort automatisch aus der Zwischenablage entfernt wird (0 = nie). */
  clipboardClearSeconds: number;
  /** Dateiendung (ohne Punkt, klein) -> Opener-ID. Sonderfall: wird nicht ueber das generische Schema gerendert. */
  fileOpeners: Record<string, string>;
  /** Eigene Reihenfolge der Listen. Sonderfall wie `fileOpeners`: kein Feld im Einstellungs-Dialog. */
  listOrder: ListOrder;
}

/** Aenderung an den VaultSettings; `listOrder` darf nur die geaenderten Listen enthalten. */
export type VaultSettingsPatch = Partial<Omit<VaultSettingsValues, 'listOrder'>> & { listOrder?: Partial<ListOrder> };

export const VAULT_SETTINGS_DEFAULTS: VaultSettingsValues = {
  autoLockMinutes: 15,
  clipboardClearSeconds: 10,
  fileOpeners: {},
  listOrder: { hosts: [], passwords: [], keys: [] },
};

export const VAULT_SETTINGS_DEFINITIONS: SettingDefinition[] = [
  {
    key: 'autoLockMinutes',
    type: 'number',
    label: 'settings.autoLock',
    description: 'settings.autoLock.description',
    default: VAULT_SETTINGS_DEFAULTS.autoLockMinutes,
    min: 0, // 0 = nie
    max: 1440,
    step: 5,
  },
  {
    key: 'clipboardClearSeconds',
    type: 'number',
    label: 'settings.clipboardClearSeconds',
    description: 'settings.clipboardClearSeconds.description',
    default: VAULT_SETTINGS_DEFAULTS.clipboardClearSeconds,
    min: 0, // 0 = nie leeren
    max: 300,
    step: 5,
  },
];

/** Registry: Definition je Key (fuer schnelle Lookups und den gemeinsamen Sanitizer). */
export const SETTING_DEFINITIONS_BY_KEY: ReadonlyMap<string, SettingDefinition> = new Map(
  [...USER_SETTINGS_DEFINITIONS, ...VAULT_SETTINGS_DEFINITIONS].map((def) => [def.key, def]),
);

// ------------------------------------------------------------------ Settings-Trees (fuer die UI)

/** UserSettings als Section-Tree (geräteweit, schon auf dem Login-Screen verfügbar). */
export const USER_SETTINGS_SECTIONS: SettingSection[] = [
  {
    id: 'appearance',
    title: 'settings.section.appearance',
    description: 'settings.section.appearance.description',
    settings: USER_SETTINGS_DEFINITIONS.filter((def) =>
      ['language', 'theme', 'terminalFontSize', 'showSystemBar'].includes(def.key),
    ),
  },
  {
    id: 'debug',
    title: 'settings.section.debug',
    description: 'settings.section.debug.description',
    settings: USER_SETTINGS_DEFINITIONS.filter((def) => def.key === 'showDebugLog'),
  },
  {
    id: 'network',
    title: 'settings.section.network',
    settings: USER_SETTINGS_DEFINITIONS.filter((def) => def.key === 'pingTarget'),
  },
  {
    id: 'transfer',
    title: 'settings.section.transfer',
    description: 'settings.section.transfer.description',
    settings: USER_SETTINGS_DEFINITIONS.filter((def) =>
      ['sftpConcurrency', 'maxUploadSpeed', 'maxDownloadSpeed', 'defaultOpener'].includes(def.key),
    ),
  },
];

/** VaultSettings als Section-Tree (pro .kdbx, portabel). */
export const VAULT_SETTINGS_SECTIONS: SettingSection[] = [
  {
    id: 'security',
    title: 'settings.section.security',
    description: 'settings.section.security.description',
    settings: VAULT_SETTINGS_DEFINITIONS.filter((def) =>
      ['autoLockMinutes', 'clipboardClearSeconds'].includes(def.key),
    ),
  },
];
/** Uebernimmt je Liste nur gueltige Reihenfolgen aus `patch`; fehlende oder ungueltige behalten den Stand aus `base`. */
export function sanitizeListOrder(base: ListOrder, patch: unknown): ListOrder {
  const candidate = (patch ?? {}) as Partial<Record<ListOrderKind, unknown>>;
  const pick = (kind: ListOrderKind): string[] => {
    const ids = candidate[kind];
    return Array.isArray(ids) && ids.every((id) => typeof id === 'string') ? [...new Set<string>(ids)] : base[kind];
  };
  return { hosts: pick('hosts'), passwords: pick('passwords'), keys: pick('keys') };
}

/** Ergaenzt gueltige Zuordnungen aus `patch`; Endungen, die nur in `base` stehen (z.B. von einem anderen Geraet), bleiben. */
export function sanitizeFileOpeners(base: Record<string, string>, patch: unknown): Record<string, string> {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return base;
  }
  const valid = Object.entries(patch).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '',
  );
  return { ...base, ...Object.fromEntries(valid) };
}

/**
 * Gemeinsamer Sanitizer: merget `patch` auf `base`, fuer definierte Keys mit
 * Default-/Clamp-/Validierungs-Logik. Nicht definierte Keys aus `patch`
 * werden verworfen; Sonderfaelle wie `fileOpeners` validiert der jeweilige Provider selbst.
 */
export function sanitizeSettings(
  definitions: SettingDefinition[],
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result = { ...base };
  for (const def of definitions) {
    if (!(def.key in patch)) {
      continue;
    }
    const value = patch[def.key];
    if (def.type === 'number') {
      // Zahl-Settings robust: auch als String ankommende Werte (z.B. aus Alt-Daten)
      // in echte Zahlen koerzieren und clammen. Nicht-finite Werte -> vorherigen behalten.
      const numeric = typeof value === 'number' ? value : Number(value);
      if (Number.isFinite(numeric)) {
        const min = def.min ?? Number.NEGATIVE_INFINITY;
        const max = def.max ?? Number.POSITIVE_INFINITY;
        result[def.key] = Math.min(max, Math.max(min, numeric));
      }
      continue;
    }
    const invalid = def.validate?.(value as SettingValue);
    if (invalid) {
      // Standard: ungueltiger Wert -> bisherigen Wert behalten. Nur ausdruecklich markierte
      // Settings (fallbackToDefault, z.B. updateChannel) fallen auf ihren Default zurueck.
      if (def.fallbackToDefault) {
        result[def.key] = def.default;
      }
      continue;
    }
    result[def.key] = value;
  }
  return result;
}
