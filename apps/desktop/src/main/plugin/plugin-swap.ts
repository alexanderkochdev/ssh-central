import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import log from 'electron-log';
import { resolvePluginDir } from './plugin-id.js';
import { readValidatedManifest } from './plugin-manifest.js';

/** Austausch eines Plugin-Ordners mit Sicherung. Alle Ordner liegen auf demselben Volume. */

const DATA_DIR = 'data';

/** Prueft den Eintrag selbst; ein Link zaehlt auch dann, wenn sein Ziel fehlt. */
export async function entryExists(path: string): Promise<boolean> {
  return fs.lstat(path).then(
    () => true,
    () => false,
  );
}

export async function removeDir(path: string): Promise<void> {
  await fs.rm(path, { recursive: true, force: true });
}

/**
 * Uebernimmt den Plugin-Storage in das Staging. Kopie statt Verschieben: bis die neue Version
 * geladen ist, muss die Sicherung vollstaendig bleiben.
 */
export async function carryOverData(installedDir: string, stagedDir: string): Promise<void> {
  const target = join(stagedDir, DATA_DIR);
  await removeDir(target);
  const source = join(installedDir, DATA_DIR);
  if (await entryExists(source)) {
    await fs.cp(source, target, { recursive: true, verbatimSymlinks: true });
  }
}

/**
 * Legt das Staging an die Zielstelle. Die vorhandene Installation wird nur umbenannt und als
 * Sicherung zurueckgegeben (`null`, wenn es keine gab).
 */
export async function swapIn(pluginsDir: string, target: string, stagedDir: string): Promise<string | null> {
  const backupDir = (await entryExists(target)) ? join(pluginsDir, `.backup-${randomUUID()}`) : null;
  if (backupDir) {
    await fs.rename(target, backupDir);
  }
  try {
    await fs.rename(stagedDir, target);
  } catch (err) {
    await swapBack(pluginsDir, target, backupDir);
    throw err;
  }
  return backupDir;
}

/** Entfernt den neuen Stand und holt die Sicherung zurueck. */
export async function swapBack(pluginsDir: string, target: string, backupDir: string | null): Promise<void> {
  if (await entryExists(target)) {
    // Erst beiseite legen: ein halb geloeschter Ordner darf die Sicherung nicht blockieren.
    const discarded = join(pluginsDir, `.staged-${randomUUID()}`);
    await fs.rename(target, discarded);
    await removeDir(discarded).catch((err) => log.warn('[plugins] Verworfene Version nicht entfernbar:', err));
  }
  if (backupDir) {
    await fs.rename(backupDir, target);
  }
}

export async function discardBackup(backupDir: string): Promise<void> {
  await removeDir(backupDir).catch((err) =>
    log.warn(`[plugins] Alte Plugin-Version konnte nicht entfernt werden (${backupDir}):`, err),
  );
}

/**
 * Raeumt Reste eines abgebrochenen Vorgangs auf. Nach einem Absturz zwischen den beiden
 * Umbenennungen ist die Sicherung die EINZIGE Kopie: fehlt das Ziel, wird sie zurueckgeholt.
 */
export async function recoverPluginDirs(pluginsDir: string): Promise<void> {
  const names = await fs.readdir(pluginsDir).catch((): string[] => []);
  for (const name of names.filter((entry) => /^\.(install|staged)-/.test(entry))) {
    await removeDir(join(pluginsDir, name)).catch((err) => log.warn('[plugins] Rest nicht entfernbar:', err));
  }
  const backups = await Promise.all(
    names
      .filter((entry) => entry.startsWith('.backup-'))
      .map(async (entry) => {
        const path = join(pluginsDir, entry);
        // Umbenennen setzt ctime: bei mehreren Sicherungen zaehlt die juengste.
        return { path, changedAt: (await fs.lstat(path)).ctimeMs };
      }),
  );
  for (const { path } of backups.sort((a, b) => b.changedAt - a.changedAt)) {
    await recoverBackup(pluginsDir, path).catch((err) => log.error('[plugins] Sicherung nicht verwertbar:', err));
  }
}

async function recoverBackup(pluginsDir: string, backupDir: string): Promise<void> {
  const manifest = await readValidatedManifest(backupDir);
  if (!manifest) {
    // Ohne ID ist kein Ziel bestimmbar; im Zweifel bleibt die Sicherung liegen.
    log.warn(`[plugins] Sicherung ohne Manifest bleibt liegen: ${backupDir}`);
    return;
  }
  const target = resolvePluginDir(pluginsDir, manifest.name);
  if (await entryExists(target)) {
    await discardBackup(backupDir);
    return;
  }
  await fs.rename(backupDir, target);
  log.info(`[plugins] "${manifest.name}" nach abgebrochener Installation wiederhergestellt.`);
}
