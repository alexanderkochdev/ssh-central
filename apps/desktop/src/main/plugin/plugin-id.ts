import { isAbsolute, relative, resolve, sep } from 'node:path';
import { withErrorCode } from '@ssh-central/ipc-contracts';

/**
 * Plugin-IDs sind extern gelieferte Daten (Manifest einer ZIP-Datei) UND werden vom Renderer
 * an die Verwaltungs-IPC geschickt. Sie landen in Dateisystempfaden
 * (`plugins/<id>`, `plugins/.secrets/<id>.json`, `<plugin>/data/storage.json`).
 * Deshalb gilt hier: erst validieren, dann irgendetwas anfassen.
 *
 * Format (bewusst restriktiv, deckt alle bisherigen Beispiel-Plugins ab):
 * - 1 bis 64 Zeichen
 * - nur `a-z`, `0-9`, `-` und `_`
 * - erstes und letztes Zeichen alphanumerisch
 *
 * Damit sind Punkte, Slashes, Backslashes, Leerzeichen, Doppelpunkte und Unicode ausgeschlossen.
 * Scoped-Paketnamen (`@scope/name`) werden NICHT als Verzeichnisname verwendet: sie werden
 * abgelehnt und muessen im Manifest ohne Scope angegeben werden (siehe docs/plugins.md).
 */
export const PLUGIN_ID_MAX_LENGTH = 64;

const PLUGIN_ID_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;

/**
 * Namen, die im Plugin-Wurzelverzeichnis von der Verwaltung selbst belegt sind. Das Muster
 * oben schliesst sie bereits aus (Punkte/`json`-Endung); die Liste ist eine zweite, explizite
 * Sperre, falls das Muster spaeter gelockert wird.
 */
export const RESERVED_PLUGIN_IDS: readonly string[] = [
  '.secrets',
  'permissions.json',
  'consent.json',
  'options.json',
  'sources.json',
  // Geerbte Objekt-Eigenschaft: `consent['constructor']` waere sonst nie leer (Freigabe ohne Zustimmung).
  'constructor',
];

export class PluginIdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginIdError';
  }
}

/** Prueft eine externe Plugin-ID (wirft nicht). */
export function isValidPluginId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PLUGIN_ID_MAX_LENGTH &&
    PLUGIN_ID_PATTERN.test(value) &&
    !RESERVED_PLUGIN_IDS.includes(value)
  );
}

/** Prueft eine externe Plugin-ID und liefert sie zurueck (wirft bei Verstoss). */
export function assertPluginId(value: unknown): string {
  if (!isValidPluginId(value)) {
    throw new PluginIdError(
      withErrorCode(
        `Ungueltige Plugin-ID. Erlaubt sind 1-${PLUGIN_ID_MAX_LENGTH} Zeichen aus a-z, 0-9, "-" und "_" ` +
          '(erstes/letztes Zeichen alphanumerisch, kein Scope-Praefix).',
        'plugin.invalidId',
      ),
    );
  }
  return value;
}

/**
 * Prueft, ob `candidate` echt INNERHALB von `root` liegt (nicht `root` selbst).
 * Nutzt `path.relative` statt String-Praefix: damit sind `..`-Ausbrueche, absolute Pfade,
 * UNC-Pfade und unterschiedliche Laufwerksbuchstaben korrekt abgedeckt.
 */
export function isInsideDirectory(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  if (rel === '' || isAbsolute(rel)) {
    return false;
  }
  return !rel.split(sep).includes('..');
}

/**
 * Loest das Installationsverzeichnis eines Plugins auf und erzwingt Containment.
 * Wirft bei ungueltiger ID oder wenn das Ziel nicht echt unterhalb von `pluginsDir` liegt.
 */
export function resolvePluginDir(pluginsDir: string, id: unknown): string {
  const pluginId = assertPluginId(id);
  const root = resolve(pluginsDir);
  const dir = resolve(root, pluginId);
  if (!isInsideDirectory(root, dir)) {
    throw new PluginIdError(`Plugin-Pfad fuer "${pluginId}" verlaesst das Plugin-Verzeichnis.`);
  }
  return dir;
}

/**
 * Loest einen vom Plugin gelieferten relativen Einstiegspfad (z. B. `main` oder `ui.entry`)
 * gegen das Plugin-Verzeichnis auf. Absolute Pfade, UNC-Pfade, Laufwerksangaben und
 * `..`-Ausbrueche werden abgelehnt: externe Daten bestimmen nie den Wurzelordner.
 */
export function resolvePluginEntry(pluginRoot: string, entry: unknown, label: string): string {
  if (typeof entry !== 'string' || entry.trim() === '') {
    throw new PluginIdError(`${label} muss ein nicht-leerer relativer Pfad sein.`);
  }
  if (entry.includes('\0')) {
    throw new PluginIdError(`${label} enthaelt ein ungueltiges Zeichen.`);
  }
  // Windows-Laufwerkspfade ("C:\x", "C:x") und UNC ("\\\\server\\share") sind absolut.
  if (isAbsolute(entry) || /^[a-zA-Z]:/.test(entry) || entry.startsWith('\\') || entry.startsWith('//')) {
    throw new PluginIdError(`${label} darf kein absoluter Pfad sein.`);
  }
  const root = resolve(pluginRoot);
  const target = resolve(root, entry);
  if (!isInsideDirectory(root, target)) {
    throw new PluginIdError(`${label} verlaesst das Plugin-Verzeichnis.`);
  }
  return target;
}
