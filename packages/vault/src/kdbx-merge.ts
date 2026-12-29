import * as kdbxweb from 'kdbxweb';
import { createHash } from 'node:crypto';
import { adoptHeader } from './kdf.js';
import { VaultError } from './types.js';
import { withErrorCode } from '@ssh-central/ipc-contracts';

/**
 * Bausteine, damit `Kdbx.merge()` von kdbxweb zuverlaessig zusammenfuehrt.
 *
 * KDBX speichert Zeiten nur sekundengenau, im Speicher haelt kdbxweb Millisekunden. Ohne Korrektur
 * gilt der eigene, laengst gespeicherte Stand als "neuer" als eine fremde Aenderung derselben
 * Sekunde und die fremde Aenderung geht verloren. Deshalb arbeiten alle Aenderungen hier mit
 * ganzen Sekunden, und jede Aenderung ist mindestens eine Sekunde neuer als ihr Vorgaenger.
 */

type KdbxItem = kdbxweb.KdbxEntry | kdbxweb.KdbxGroup;

const SECOND_MS = 1000;
const RECYCLE_BIN = 'recycle-bin';

function toWholeSecond(ms: number): number {
  return Math.floor(ms / SECOND_MS) * SECOND_MS;
}

/** Zeitpunkt einer Aenderung: ganze Sekunde und immer spaeter als der vorige Stand. */
function nextChange(previous: Date | undefined): Date {
  const earliest = previous ? toWholeSecond(previous.getTime()) + SECOND_MS : 0;
  return new Date(Math.max(toWholeSecond(Date.now()), earliest));
}

/** Kuerzt die Zeiten eines gerade angelegten Objekts auf ganze Sekunden. */
export function normalizeNewTimes(item: KdbxItem): void {
  const now = new Date(toWholeSecond(Date.now()));
  item.times.creationTime = now;
  item.times.lastModTime = now;
  item.times.lastAccessTime = now;
  item.times.locationChanged = now;
}

/** Aendert einen bestehenden Eintrag: alter Stand in die Historie, danach neue Aenderungszeit. */
export function changeEntry(db: kdbxweb.Kdbx, entry: kdbxweb.KdbxEntry, apply: () => void): void {
  entry.pushHistory();
  const maxItems = db.meta.historyMaxItems;
  if (typeof maxItems === 'number' && maxItems >= 0 && entry.history.length > maxItems) {
    entry.removeHistory(0, entry.history.length - maxItems);
  }
  apply();
  const changed = nextChange(entry.times.lastModTime);
  entry.times.lastModTime = changed;
  entry.times.lastAccessTime = changed;
}

/** Verschiebt einen Eintrag in den Papierkorb (bzw. loescht ihn, wenn der Papierkorb aus ist). */
export function removeEntry(db: kdbxweb.Kdbx, entry: kdbxweb.KdbxEntry): void {
  ensureRecycleBin(db);
  const previous = entry.times.locationChanged;
  db.remove(entry);
  entry.times.locationChanged = nextChange(previous);
}

/** Holt einen Eintrag in eine Gruppe zurueck (z.B. aus dem Papierkorb). */
export function moveEntry(db: kdbxweb.Kdbx, entry: kdbxweb.KdbxEntry, group: kdbxweb.KdbxGroup): void {
  const previous = entry.times.locationChanged;
  db.move(entry, group);
  entry.times.locationChanged = nextChange(previous);
}

function ensureRecycleBin(db: kdbxweb.Kdbx): void {
  const { meta } = db;
  if (!meta.recycleBinEnabled || (meta.recycleBinUuid && db.getGroup(meta.recycleBinUuid))) {
    return;
  }
  // Feste ID: legen zwei Geraete den Papierkorb unabhaengig an, bleibt es nach dem Merge einer.
  const previousChange = meta.recycleBinChanged;
  const existing = db.getGroup(deriveUuid(RECYCLE_BIN));
  const uuid = existing?.uuid ?? stableUuid(db, RECYCLE_BIN);
  if (!existing) {
    db.createRecycleBin();
    const bin = db.getGroup(meta.recycleBinUuid!)!;
    bin.uuid = uuid;
    normalizeNewTimes(bin);
  }
  meta.recycleBinUuid = uuid;
  meta.recycleBinChanged = nextChange(previousChange);
}

/** Aus einem Namen abgeleitete, auf allen Geraeten gleiche KDBX-UUID. */
export function deriveUuid(name: string): kdbxweb.KdbxUuid {
  const digest = createHash('sha256').update(`ssh-central:${name}`).digest();
  return toKdbxUuid(digest.subarray(0, 16));
}

export function toKdbxUuid(bytes: Uint8Array): kdbxweb.KdbxUuid {
  return new kdbxweb.KdbxUuid(Uint8Array.from(bytes).buffer);
}

/**
 * Wie `deriveUuid`, weicht aber auf eine zufaellige ID aus, wenn die feste schon vergeben oder
 * als geloescht vermerkt ist (doppelte IDs machen den Merge unmoeglich, geloeschte verschwinden).
 */
export function stableUuid(db: kdbxweb.Kdbx, name: string): kdbxweb.KdbxUuid {
  const uuid = deriveUuid(name);
  return isUuidUsed(db, uuid) ? kdbxweb.KdbxUuid.random() : uuid;
}

function isUuidUsed(db: kdbxweb.Kdbx, uuid: kdbxweb.KdbxUuid): boolean {
  for (const item of db.getDefaultGroup().allGroupsAndEntries()) {
    if (item.uuid.equals(uuid)) {
      return true;
    }
  }
  return isTombstoned(db, uuid);
}

/** true, wenn die ID im Tresor als endgueltig geloescht vermerkt ist. */
export function isTombstoned(db: kdbxweb.Kdbx, uuid: kdbxweb.KdbxUuid | string): boolean {
  return db.deletedObjects.some((deleted) => deleted.uuid?.equals(uuid));
}

/**
 * Fuehrt den Stand der Datei (`disk`) in den Stand im Speicher (`local`) ein. Aenderungen beider
 * Seiten bleiben erhalten; bei demselben Eintrag gewinnt der neuere Stand, der andere landet in
 * seiner Historie. `disk` darf danach nicht mehr verwendet werden.
 */
export function mergeDatabase(local: kdbxweb.Kdbx, disk: kdbxweb.Kdbx): void {
  if (!local.getDefaultGroup().uuid.equals(disk.getDefaultGroup().uuid)) {
    throw new VaultError(
      withErrorCode(
        'Die Tresor-Datei wurde durch eine andere Datenbank ersetzt. Es wurde nichts gespeichert und nichts ' +
          'überschrieben. Bitte den Tresor sperren und erneut entsperren.',
        'vault.fileReplaced',
      ),
    );
  }
  const diskEntries = new Map([...disk.getDefaultGroup().allEntries()].map((entry) => [entry.uuid.id, entry]));
  const localGroupIds = new Set([...local.getDefaultGroup().allGroups()].map((group) => group.uuid.id));

  // Beide Seiten in derselben Sekunde geaendert: kdbxweb verwirft sonst einen Stand ohne Historie.
  for (const entry of local.getDefaultGroup().allEntries()) {
    const other = diskEntries.get(entry.uuid.id);
    if (other && entry.lastModTime === other.lastModTime && !hasSameFields(entry, other)) {
      entry.times.lastModTime = nextChange(entry.times.lastModTime);
    }
  }

  local.merge(disk);

  // kdbxweb kopiert diese KeePass-Felder beim Merge nicht mit.
  for (const entry of local.getDefaultGroup().allEntries()) {
    const other = diskEntries.get(entry.uuid.id);
    if (other && entry.lastModTime === other.lastModTime) {
      entry.customData = other.customData;
      entry.qualityCheck = other.qualityCheck;
      entry.previousParentGroup = other.previousParentGroup;
    }
  }
  for (const group of disk.getDefaultGroup().allGroups()) {
    const merged = localGroupIds.has(group.uuid.id) ? undefined : local.getGroup(group.uuid);
    if (merged) {
      merged.customData = group.customData;
      merged.tags = group.tags;
      merged.previousParentGroup = group.previousParentGroup;
    }
  }
  // Format und KDF der Datei uebernehmen (z.B. in KeePassXC verschaerft), aber nie schwaecher werden.
  adoptHeader(local, disk);
}

function hasSameFields(a: kdbxweb.KdbxEntry, b: kdbxweb.KdbxEntry): boolean {
  const text = (value: kdbxweb.KdbxEntryField | undefined): string | undefined =>
    value === undefined || typeof value === 'string' ? value : value.getText();
  const names = new Set([...a.fields.keys(), ...b.fields.keys()]);
  return [...names].every((name) => (text(a.fields.get(name)) ?? '') === (text(b.fields.get(name)) ?? ''));
}
