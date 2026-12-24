import * as kdbxweb from 'kdbxweb';
import { changeEntry, deriveUuid, isTombstoned, moveEntry, normalizeNewTimes, toKdbxUuid } from './kdbx-merge.js';

/**
 * Hosts als KDBX-Eintraege: ein Eintrag je Host, damit der Merge zweier Geraete je Host entscheidet.
 * Erkannt wird ein Host an seinem Datenfeld, nicht an der Gruppe - er bleibt ein Host, auch wenn ihn
 * jemand in KeePassXC verschiebt. Titel ist der Anzeigename, massgeblich ist allein das Datenfeld.
 */
const HOST_DATA_FIELD = 'SSHCentralHost';

/** Gespeicherte Host-Daten. Die fachliche Pruefung der Felder uebernimmt der Aufrufer. */
export interface HostRecord {
  id: string;
  /** Anzeigename des Eintrags in KeePassXC. */
  title: string;
  data: Record<string, unknown>;
}

export function isHostEntry(entry: kdbxweb.KdbxEntry): boolean {
  return entry.fields.has(HOST_DATA_FIELD);
}

/** Alle lesbaren Hosts ausserhalb des Papierkorbs. Unlesbare Eintraege bleiben unangetastet. */
export function readHostRecords(db: kdbxweb.Kdbx): HostRecord[] {
  return [...findLiveHosts(db).values()].map(({ record }) => record);
}

/** Zahl der Host-Eintraege, deren Daten nicht lesbar sind (nur Diagnose). */
export function countUnreadableHosts(db: kdbxweb.Kdbx): number {
  return liveHostEntries(db).filter((entry) => !parseRecord(entry)).length;
}

/**
 * Legt einen Host an oder aktualisiert ihn. Liefert false, wenn unter seiner ID ein unlesbarer
 * Eintrag liegt (z.B. von einer neueren App-Version) - der wird nicht ueberschrieben.
 */
export function writeHostRecord(db: kdbxweb.Kdbx, record: HostRecord, getGroup: () => kdbxweb.KdbxGroup): boolean {
  const apply = (entry: kdbxweb.KdbxEntry): void => {
    entry.fields.set('Title', record.title);
    entry.fields.set(HOST_DATA_FIELD, kdbxweb.ProtectedValue.fromString(JSON.stringify(record.data)));
  };

  const live = findLiveHosts(db).get(record.id);
  if (live) {
    changeEntry(db, live.entry, () => apply(live.entry));
    return true;
  }

  const uuid = hostUuid(record.id);
  const known = findAnyEntry(db, uuid);
  if (known) {
    if (!isHostEntry(known) || !isInRecycleBin(db, known)) {
      return false;
    }
    moveEntry(db, known, getGroup());
    changeEntry(db, known, () => apply(known));
    return true;
  }

  const entry = db.createEntry(getGroup());
  // Endgueltig geloeschte IDs wuerde der Merge sofort wieder entfernen.
  entry.uuid = isTombstoned(db, uuid) ? kdbxweb.KdbxUuid.random() : uuid;
  entry.icon = kdbxweb.Consts.Icons.NetworkServer;
  normalizeNewTimes(entry);
  apply(entry);
  return true;
}

export function findHostEntries(db: kdbxweb.Kdbx, id: string): kdbxweb.KdbxEntry[] {
  return liveHostEntries(db).filter((entry) => parseRecord(entry)?.id === id);
}

/** Zeitpunkt, zu dem der Host geloescht wurde; undefined, wenn davon nichts bekannt ist. */
export function findHostDeletionTime(db: kdbxweb.Kdbx, id: string): number | undefined {
  const uuid = hostUuid(id);
  const entry = findAnyEntry(db, uuid);
  if (entry) {
    return isInRecycleBin(db, entry) ? entry.locationChanged : undefined;
  }
  return db.deletedObjects.find((deleted) => deleted.uuid?.equals(uuid))?.deletionTime?.getTime();
}

/** true, wenn ein Eintrag dieser ID im Tresor liegt oder lag (auch geloescht). */
export function isKnownEntry(db: kdbxweb.Kdbx, id: string): boolean {
  return findAnyEntry(db, id) !== undefined || isTombstoned(db, id);
}

/**
 * Die KDBX-UUID ergibt sich aus der Host-ID: uebernehmen zwei Geraete denselben Host unabhaengig
 * voneinander, entsteht derselbe Eintrag und kein Duplikat.
 */
function hostUuid(id: string): kdbxweb.KdbxUuid {
  const hex = id.replaceAll('-', '');
  return /^[0-9a-f]{32}$/i.test(hex) ? toKdbxUuid(Buffer.from(hex, 'hex')) : deriveUuid(`host:${id}`);
}

/** Host-ID -> Eintrag. Bei in KeePassXC duplizierten Eintraegen gilt der urspruengliche, sonst der neueste. */
function findLiveHosts(db: kdbxweb.Kdbx): Map<string, { entry: kdbxweb.KdbxEntry; record: HostRecord }> {
  const hosts = new Map<string, { entry: kdbxweb.KdbxEntry; record: HostRecord }>();
  for (const entry of liveHostEntries(db)) {
    const record = parseRecord(entry);
    if (!record) {
      continue;
    }
    const uuid = hostUuid(record.id);
    const current = hosts.get(record.id)?.entry;
    const isPreferred =
      !current || entry.uuid.equals(uuid) || (!current.uuid.equals(uuid) && entry.lastModTime > current.lastModTime);
    if (isPreferred) {
      hosts.set(record.id, { entry, record });
    }
  }
  return hosts;
}

function liveHostEntries(db: kdbxweb.Kdbx): kdbxweb.KdbxEntry[] {
  return [...db.getDefaultGroup().allEntries()].filter((entry) => isHostEntry(entry) && !isInRecycleBin(db, entry));
}

function parseRecord(entry: kdbxweb.KdbxEntry): HostRecord | undefined {
  const text = (name: string): string => {
    const value = entry.fields.get(name);
    return value === undefined ? '' : typeof value === 'string' ? value : value.getText();
  };
  try {
    const data = JSON.parse(text(HOST_DATA_FIELD)) as unknown;
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      return undefined;
    }
    const { id } = data as Record<string, unknown>;
    return typeof id === 'string' && id.length > 0
      ? { id, title: text('Title'), data: data as Record<string, unknown> }
      : undefined;
  } catch {
    return undefined;
  }
}

function findAnyEntry(db: kdbxweb.Kdbx, uuid: kdbxweb.KdbxUuid | string): kdbxweb.KdbxEntry | undefined {
  for (const entry of db.getDefaultGroup().allEntries()) {
    if (entry.uuid.equals(uuid)) {
      return entry;
    }
  }
  return undefined;
}

function isInRecycleBin(db: kdbxweb.Kdbx, entry: kdbxweb.KdbxEntry): boolean {
  const { recycleBinUuid } = db.meta;
  for (let group = entry.parentGroup; group; group = group.parentGroup) {
    if (recycleBinUuid && group.uuid.equals(recycleBinUuid)) {
      return true;
    }
  }
  return false;
}
