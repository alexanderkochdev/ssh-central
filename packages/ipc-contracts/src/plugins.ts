/** Plugin-Plattform: Metadaten, UI, IPC-Bridge, Dialoge, Secrets, Persistenz, Berechtigungen, Host-Faehigkeiten. */

/** Alle bekannten SDK-Berechtigungen (Laufzeit-Liste fuer die Validierung externer Daten). */
export const PLUGIN_PERMISSIONS = ['hosts', 'exec', 'terminal', 'sftp', 'windows', 'settings'] as const;

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

/** Prueft, ob ein extern gelieferter Wert eine bekannte Berechtigung ist. */
export function isPluginPermission(value: unknown): value is PluginPermission {
  return typeof value === 'string' && (PLUGIN_PERMISSIONS as readonly string[]).includes(value);
}

export interface PluginTab {
  id: string;
  label: string;
}

/** Nicht-sensitive Plugin-Metadaten fuer den Renderer. */
export interface PluginInfo {
  name: string;
  version: string;
  description?: string;
  enabled: boolean;
  tabs: PluginTab[];
  /** true, wenn das Plugin eine eigene UI-Seite (ui.entry) mitbringt. */
  hasUi: boolean;
  /**
   * WIRKSAME Faehigkeiten = vom Benutzer erteilte (und noch gueltige) Berechtigungen.
   * Manifest-Deklarationen sind KEINE Zustimmung und tauchen hier nicht automatisch auf.
   */
  permissions: PluginPermission[];
  /** Vom Manifest angeforderte Faehigkeiten (nur Information fuer den Zustimmungsdialog). */
  requestedPermissions: PluginPermission[];
  /**
   * true, wenn der Benutzer dieses Plugin (in der aktuellen Berechtigungs-Konstellation)
   * freigegeben hat. Nicht freigegebene Plugins werden NICHT geladen (kein Code-Run).
   */
  approved: boolean;
  /** Pro-Plugin-Optionen (z.B. Berechtigungen automatisch erlauben). */
  options: PluginOptions;
  /** GitHub-Repo (`owner/repo`), aus dem Updates kommen; `null` ohne bekannte Quelle. */
  repo: string | null;
}

// ------------------------------------------------------------ Tabs / UI

export interface PluginTabRequest {
  plugin: string;
  tabId: string;
}

/** Von einem Text-Tab gelieferter Inhalt ODER eine UI-Seite (url). */
export interface PluginTabData {
  title: string;
  body?: string;
  /** Falls gesetzt: laedt die Plugin-UI-Seite (plugin://) statt Klartext. */
  url?: string;
  /** Initiale Daten fuer die UI-Seite. */
  data?: unknown;
}

// ------------------------------------------------------------ IPC-Bridge

export interface PluginIpcInvokeRequest {
  plugin: string;
  channel: string;
  payload: unknown;
}

export interface PluginIpcInvokeResponse {
  ok: boolean;
  value?: unknown;
  error?: string;
}

export interface PluginIpcPush {
  plugin: string;
  channel: string;
  payload: unknown;
}

// ------------------------------------------------------------ Dialoge

export type PluginDialogKind = 'prompt' | 'multiline' | 'secret' | 'confirm' | 'select';

export interface PluginDialogOption {
  value: string;
  label: string;
}

export interface PluginDialogRequest {
  plugin: string;
  kind: PluginDialogKind;
  title: string;
  message?: string;
  label?: string;
  defaultValue?: string;
  okLabel?: string;
  cancelLabel?: string;
  options?: PluginDialogOption[];
}

// ------------------------------------------------------------ Secrets / Persistenz

export interface PluginSecretKeyRequest {
  plugin: string;
  key: string;
}
export interface PluginSecretSetRequest {
  plugin: string;
  key: string;
  value: string;
}
export interface PluginStorageKeyRequest {
  plugin: string;
  key: string;
}
export interface PluginStorageSetRequest {
  plugin: string;
  key: string;
  value: string;
}

// ------------------------------------------------------------ Berechtigungen

export interface PluginPermissionRequest {
  plugin: string;
  permission: PluginPermission;
}

// ------------------------------------------------------------ Optionen (pro Plugin)

/** Optionen eines Plugins (gespeichert in `plugins/options.json`). */
export interface PluginOptions {
  /**
   * Berechtigungsabfragen (`askPermission`) dieses Plugins automatisch erlauben und den Dialog
   * ueberspringen. Die Freigabe des Plugin-Codes (`consent.json`) bleibt davon unberuehrt.
   */
  autoApprovePermissions: boolean;
}

export const PLUGIN_OPTIONS_DEFAULTS: PluginOptions = {
  autoApprovePermissions: false,
};

export type PluginOptionsPatch = Partial<PluginOptions>;

export interface PluginSetOptionsRequest {
  plugin: string;
  options: PluginOptionsPatch;
}

// ------------------------------------------------------------ Host-Faehigkeiten (P3)

export interface PluginTerminalOpenRequest {
  plugin: string;
  hostId: string;
  command?: string;
}
export interface PluginTerminalWriteRequest {
  plugin: string;
  sessionId: string;
  data: string;
}
export interface PluginTerminalCloseRequest {
  plugin: string;
  sessionId: string;
}
export interface PluginSftpTransferRequest {
  plugin: string;
  direction: 'upload' | 'download';
  hostId: string;
  localPath: string;
  remotePath: string;
}
export interface PluginSftpCancelRequest {
  plugin: string;
  id: string;
}
export interface PluginWindowOpenRequest {
  plugin: string;
  url: string;
  title?: string;
  width?: number;
  height?: number;
}
export interface PluginWindowCloseRequest {
  plugin: string;
  id: string;
}

// ------------------------------------------------------------ Lebenszyklus

export interface PluginSetEnabledRequest {
  name: string;
  enabled: boolean;
}

/**
 * Freigabe (Zustimmung) eines Plugins vor der ersten Aktivierung. `requestedPermissions`
 * ist nur ein Abgleichswert der UI - massgeblich ist das Manifest im Plugin-Ordner; weicht
 * die Menge ab, wird neu gefragt.
 */
export interface PluginApprovalRequest {
  name: string;
  requestedPermissions?: PluginPermission[];
}

// ------------------------------------------------------------ Logging (US-9.2)

export type PluginLogLevel = 'info' | 'warn' | 'error';

/** Ein vom Plugin ueber `api.log.*` erzeugter Log-Eintrag. */
export interface PluginLogEntry {
  plugin: string;
  level: PluginLogLevel;
  message: string;
  ts: number;
}
