import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import log from 'electron-log';
import { isPluginPermission, type PluginOptions, type PluginPermission } from '@ssh-central/ipc-contracts';
import { renameWithRetry } from '@ssh-central/vault';
import { removePath, writeFileAtomic } from './fs-retry.js';
import { isValidPluginId, resolvePluginDir } from './plugin-id.js';
import { readValidatedManifest } from './plugin-manifest.js';
import { parseRepoSlug } from './plugin-repo.js';

/**
 * Austausch eines Plugin-Ordners mit Sicherung. Alle Ordner liegen auf demselben Volume.
 *
 * Neben der Sicherung `.backup-<uuid>` liegt `.backup-<uuid>.json` mit den bisherigen Rechten.
 * Solange die Sicherung so heisst, gilt der Austausch als unfertig: das ist auch der Zustand,
 * waehrend die neue Version laedt. Erst ihr erfolgreicher Start benennt sie in `.staged-*` um.
 */

const DATA_DIR = 'data';
const BACKUP_PATTERN = /^(\.backup-[^.]+)(\.json)?$/;

/** Alles, was ausserhalb des Plugin-Ordners zur Installation gehoert; `null` heisst nicht vorhanden. */
export interface PluginRights {
  consent: PluginPermission[] | null;
  permissions: PluginPermission[] | null;
  options: PluginOptions | null;
  repo: string | null;
  /** Rohinhalt der Secret-Datei (nur Ciphertext). */
  secrets: string | null;
}

interface SwapRecord {
  name: string;
  /** false: Neuinstallation, ein Abbruch entfernt den Ordner wieder. */
  hadPrevious: boolean;
  /** Ersatz fuer das Umbenennen, falls die Sicherung gesperrt ist. */
  committed: boolean;
  createdAt: number;
  rights: PluginRights;
}

export interface PluginSwap {
  pluginsDir: string;
  target: string;
  /** Pfad der Sicherung; die Begleitdatei traegt zusaetzlich `.json`. */
  backupDir: string;
  record: SwapRecord;
}

/** Prueft den Eintrag selbst; ein Link zaehlt auch dann, wenn sein Ziel fehlt. */
export async function entryExists(path: string): Promise<boolean> {
  return fs.lstat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Uebernimmt den Plugin-Storage in das Staging. Kopie statt Verschieben: bis die neue Version
 * geladen ist, muss die Sicherung vollstaendig bleiben.
 */
export async function carryOverData(installedDir: string, stagedDir: string): Promise<void> {
  const target = join(stagedDir, DATA_DIR);
  await removePath(target);
  const source = join(installedDir, DATA_DIR);
  if (await entryExists(source)) {
    await fs.cp(source, target, { recursive: true, verbatimSymlinks: true });
  }
}

/** Legt das Staging an die Zielstelle; ein vorhandener Ordner wird zur Sicherung. */
export async function beginSwap(
  pluginsDir: string,
  name: string,
  stagedDir: string,
  rights: PluginRights,
): Promise<PluginSwap> {
  const target = resolvePluginDir(pluginsDir, name);
  const hadPrevious = await entryExists(target);
  const swap: PluginSwap = {
    pluginsDir,
    target,
    backupDir: join(pluginsDir, `.backup-${randomUUID()}`),
    record: { name, hadPrevious, committed: false, createdAt: Date.now(), rights },
  };
  await writeRecord(swap);
  try {
    if (hadPrevious) await renameWithRetry(target, swap.backupDir);
    await renameWithRetry(stagedDir, target);
  } catch (err) {
    if (hadPrevious && !(await entryExists(swap.backupDir))) await removePath(recordPath(swap.backupDir));
    else await undoSwap(swap);
    throw err;
  }
  return swap;
}

/** Schliesst den Austausch ab. Danach stellt auch ein Absturz die alte Version nicht mehr her. */
export function commitSwap({ pluginsDir, backupDir, record }: PluginSwap): Promise<void> {
  return commitBackup(pluginsDir, backupDir, record);
}

/**
 * Entfernt den neuen Stand und holt die Sicherung zurueck. Scheitert das, bleiben Sicherung und
 * Begleitdatei fuer `recoverSwaps` liegen.
 */
export async function undoSwap({ pluginsDir, target, backupDir, record }: PluginSwap): Promise<void> {
  if (await entryExists(target)) {
    // Erst beiseite legen: ein halb geloeschter Ordner darf die Sicherung nicht blockieren.
    const discarded = join(pluginsDir, `.staged-${randomUUID()}`);
    await renameWithRetry(target, discarded);
    await removeQuietly(discarded);
  }
  if (record.hadPrevious) {
    await renameWithRetry(backupDir, target);
  }
  await removePath(recordPath(backupDir));
}

/** Entfernt liegen gebliebenes Staging. Nur beim App-Start: danach gehoert es laufenden Vorgaengen. */
export async function removeStaleStaging(pluginsDir: string): Promise<void> {
  for (const name of await listNames(pluginsDir)) {
    if (/^\.(install|staged)-/.test(name) || /^\.backup-.*\.tmp$/.test(name)) {
      await removeQuietly(join(pluginsDir, name));
    }
  }
}

export interface RecoveryResult {
  restored: string[];
  /** Plugins, deren Sicherung noch nicht zurueckgeholt werden konnte; ihr Ordner ist unzuverlaessig. */
  blocked: Set<string>;
}

interface FoundBackup {
  backupDir: string;
  hasDir: boolean;
  record: SwapRecord | null;
  /** Begleitdatei vorhanden, aber nicht auswertbar: der Stand ist unbekannt. */
  isUnreadable: boolean;
  name: string;
  changedAt: number;
}

/**
 * Setzt unfertige Installationen zurueck. Rechte zuerst: bricht auch das ab, laeuft es beim
 * naechsten Mal von vorn. Ein unlesbarer Eintrag haelt die uebrigen nicht auf.
 *
 * `committed` nennt Sicherungen, deren neue Version in diesem Prozess bereits laeuft. Sie gelten
 * als abgeschlossen, auch wenn das auf der Platte nicht vermerkt werden konnte.
 */
export async function recoverSwaps(
  pluginsDir: string,
  restoreRights: (name: string, rights: PluginRights) => Promise<void>,
  committed: ReadonlySet<string>,
): Promise<RecoveryResult> {
  const result: RecoveryResult = { restored: [], blocked: new Set() };
  const settled = new Set<string>();
  // Je Plugin zaehlt nur die neueste Sicherung.
  for (const backup of await findBackups(pluginsDir)) {
    const { backupDir, hasDir, record, name } = backup;
    try {
      const target = resolvePluginDir(pluginsDir, name);
      if (backup.isUnreadable && (await entryExists(target))) {
        log.warn(`[plugins] Begleitdatei unlesbar, Sicherung bleibt liegen: ${backupDir}`);
        continue;
      }
      if (settled.has(name) || committed.has(backupDir) || (await isFinished(backup, target))) {
        if (!result.blocked.has(name)) await commitBackup(pluginsDir, backupDir, record);
        continue;
      }
      settled.add(name);
      result.blocked.add(name);
      if (record) await restoreRights(name, record.rights);
      await undoSwap({ pluginsDir, target, backupDir, record: record ?? recordWithoutRights(name, hasDir) });
      result.blocked.delete(name);
      result.restored.push(name);
      log.info(`[plugins] "${name}" nach abgebrochener Installation wiederhergestellt.`);
    } catch (err) {
      log.error(`[plugins] Sicherung von "${name}" nicht verwertbar:`, err);
    }
  }
  return result;
}

/** Entfernt alle Sicherungen eines Plugins (Deinstallation). */
export async function discardBackups(pluginsDir: string, name: string): Promise<void> {
  for (const backup of await findBackups(pluginsDir)) {
    if (backup.name === name) await commitBackup(pluginsDir, backup.backupDir, backup.record);
  }
}

async function isFinished({ hasDir, record }: FoundBackup, target: string): Promise<boolean> {
  // Ohne Begleitdatei stammt die Sicherung aus einer App-Version, die sie erst nach dem
  // vollstaendigen Austausch loeschte: ein vorhandenes Ziel ist dort die fertige neue Version.
  if (!record) return entryExists(target);
  // Ohne Sicherungsordner wurde noch nichts getauscht oder bereits alles abgeschlossen.
  return record.committed || (record.hadPrevious && !hasDir);
}

async function findBackups(pluginsDir: string): Promise<FoundBackup[]> {
  const names = await listNames(pluginsDir);
  const bases = new Set(names.map((name) => BACKUP_PATTERN.exec(name)?.[1]).filter((base) => base !== undefined));
  const found: FoundBackup[] = [];
  for (const base of bases) {
    const backupDir = join(pluginsDir, base);
    try {
      const hasDir = names.includes(base);
      const { record, isUnreadable } = await readRecord(backupDir);
      const changedAt = record?.createdAt ?? (hasDir ? (await fs.lstat(backupDir)).ctimeMs : 0);
      const name = record?.name ?? (await readValidatedManifest(backupDir))?.name;
      if (name) found.push({ backupDir, hasDir, record, isUnreadable, name, changedAt });
      // Ohne ID ist kein Ziel bestimmbar; im Zweifel bleibt die Sicherung liegen.
      else log.warn(`[plugins] Sicherung ohne Manifest bleibt liegen: ${base}`);
    } catch (err) {
      log.warn(`[plugins] Sicherung ${base} nicht lesbar:`, err);
    }
  }
  return found.sort((a, b) => b.changedAt - a.changedAt);
}

/**
 * Entwertet eine Sicherung, bevor sie geloescht wird: das Loeschen selbst darf scheitern, ohne dass
 * die Wiederherstellung den Austausch spaeter fuer unfertig haelt.
 */
async function commitBackup(pluginsDir: string, backupDir: string, record: SwapRecord | null): Promise<void> {
  const hasDir = await entryExists(backupDir);
  if (record && !record.committed && (hasDir || !record.hadPrevious)) {
    await writeRecord({ backupDir, record: { ...record, committed: true } }).catch((err) =>
      log.error('[plugins] Abschluss der Installation nicht vermerkbar:', err),
    );
  }
  if (hasDir) {
    const discarded = join(pluginsDir, `.staged-${randomUUID()}`);
    try {
      await renameWithRetry(backupDir, discarded);
    } catch (err) {
      log.warn('[plugins] Sicherung gesperrt, wird spaeter entfernt:', err);
      return;
    }
    await removeQuietly(discarded);
  }
  await removeQuietly(recordPath(backupDir));
}

function recordPath(backupDir: string): string {
  return `${backupDir}.json`;
}

async function writeRecord({ backupDir, record }: Pick<PluginSwap, 'backupDir' | 'record'>): Promise<void> {
  await writeFileAtomic(recordPath(backupDir), JSON.stringify(record), 0o600);
}

async function readRecord(backupDir: string): Promise<Pick<FoundBackup, 'record' | 'isUnreadable'>> {
  let raw: Partial<SwapRecord> | null;
  try {
    raw = JSON.parse(await fs.readFile(recordPath(backupDir), 'utf8'));
  } catch (err) {
    return { record: null, isUnreadable: (err as NodeJS.ErrnoException).code !== 'ENOENT' };
  }
  if (!isValidPluginId(raw?.name)) return { record: null, isUnreadable: true };
  const { consent, permissions, options, repo, secrets } = raw.rights ?? {};
  const known = (list: unknown): PluginPermission[] | null =>
    Array.isArray(list) ? list.filter(isPluginPermission) : null;
  const record: SwapRecord = {
    name: raw.name,
    hadPrevious: raw.hadPrevious !== false,
    committed: raw.committed === true,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    rights: {
      consent: known(consent),
      permissions: known(permissions),
      options: options ? { autoApprovePermissions: options.autoApprovePermissions === true } : null,
      repo: parseRepoSlug(repo),
      secrets: typeof secrets === 'string' ? secrets : null,
    },
  };
  return { record, isUnreadable: false };
}

function recordWithoutRights(name: string, hadPrevious: boolean): SwapRecord {
  const rights = { consent: null, permissions: null, options: null, repo: null, secrets: null };
  return { name, hadPrevious, committed: false, createdAt: 0, rights };
}

async function listNames(dir: string): Promise<string[]> {
  return fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') log.warn('[plugins] Plugin-Ordner nicht lesbar:', err);
    return [];
  });
}

async function removeQuietly(path: string): Promise<void> {
  await removePath(path).catch((err) => log.warn('[plugins] Rest nicht entfernbar:', err));
}
