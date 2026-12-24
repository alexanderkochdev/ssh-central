import type { Host, HostSecretRefs, SftpBookmark, SftpStartMode } from '@ssh-central/ipc-contracts';
import type { HostRecord } from '@ssh-central/vault';

const MAX_PORT = 65_535;
const START_MODES: readonly SftpStartMode[] = ['ask', 'home', 'last'];

/**
 * Prueft gespeicherte Host-Daten (Tresor oder hosts.json). undefined, wenn die Verbindungsdaten nicht
 * brauchbar sind. Fehlende Nebenangaben werden ergaenzt, unbekannte Felder (neuere App-Version)
 * bleiben erhalten.
 */
export function parseHost(value: unknown): Host | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const { id, name, host, port, username, authMethod } = value;
  if (
    !isFilled(id) ||
    !isFilled(host) ||
    typeof name !== 'string' ||
    typeof username !== 'string' ||
    !Number.isInteger(port) ||
    (port as number) < 1 ||
    (port as number) > MAX_PORT ||
    (authMethod !== 'password' && authMethod !== 'key')
  ) {
    return undefined;
  }
  return {
    ...value,
    id,
    name,
    host,
    port: port as number,
    username,
    authMethod,
    secrets: parseSecretRefs(value.secrets),
    tags: Array.isArray(value.tags) ? value.tags.filter((tag) => typeof tag === 'string') : [],
    fingerprint: optionalText(value.fingerprint),
    notes: optionalText(value.notes),
    lastSftpDir: optionalText(value.lastSftpDir),
    sftpBookmarks: Array.isArray(value.sftpBookmarks) ? value.sftpBookmarks.filter(isBookmark) : undefined,
    sftpStartMode: START_MODES.find((mode) => mode === value.sftpStartMode),
    createdAt: toTimestamp(value.createdAt),
    updatedAt: toTimestamp(value.updatedAt),
  };
}

/** Host fuer den Tresor. `lastSftpDir` ist geraetelokal und wird nie im Tresor gespeichert. */
export function toHostRecord(host: Host): HostRecord {
  const data: Record<string, unknown> = { ...host };
  delete data.lastSftpDir;
  return { id: host.id, title: host.name, data };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function toTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function parseSecretRefs(value: unknown): HostSecretRefs {
  return isObject(value) ? Object.fromEntries(Object.entries(value).filter(([, ref]) => isFilled(ref))) : {};
}

function isBookmark(value: unknown): value is SftpBookmark {
  return (
    isObject(value) &&
    [value.slug, value.label, value.description, value.path].every((field) => typeof field === 'string')
  );
}
