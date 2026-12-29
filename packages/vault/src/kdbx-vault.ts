import * as kdbxweb from 'kdbxweb';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { registerArgon2 } from './argon2.js';
import { runExclusive } from './exclusive.js';
import {
  countUnreadableHosts,
  findHostDeletionTime,
  findHostEntries,
  isHostEntry,
  isKnownEntry,
  readHostRecords,
  writeHostRecord,
  type HostRecord,
} from './host-entries.js';
import { changeEntry, mergeDatabase, normalizeNewTimes, removeEntry, stableUuid } from './kdbx-merge.js';
import { isArgon2, isBelowTarget, KDF_TARGET, raiseToTarget, type KdfStrength } from './kdf.js';
import type { SecretFields, VaultEntry, VaultState } from './types.js';
import { VaultError } from './types.js';
import { withErrorCode } from '@ssh-central/ipc-contracts';
import { renameWithRetry } from './rename-with-retry.js';

const VAULT_NAME = 'SSH Central';
const MIN_MASTER_PASSWORD_LENGTH = 12;

/**
 * Dedizierte KDBX-Gruppe + Eintrag fuer die App-VaultSettings (nie als Passwort anzeigen).
 * Hinweis: Der Name MUSS sich von der Root-Gruppe (VAULT_NAME = "SSH Central") unterscheiden,
 * sonst wuerde listEntries faelschlich auch die Root-Gruppe ueberspringen.
 */
const APP_SETTINGS_GROUP = 'SSH Central App';
const APP_SETTINGS_TITLE = 'Settings';
/** Untergruppe der App-Gruppe mit einem Eintrag je Host. */
const HOSTS_GROUP = 'Hosts';

/** So oft darf die Datei waehrend EINES Speichervorgangs erneut von aussen geaendert werden. */
const MAX_SAVE_ATTEMPTS = 5;

/** Entsperrter Stand: Datenbank im Speicher + die (verschluesselten) Dateibytes, die ihr entsprechen. */
interface OpenVault {
  db: kdbxweb.Kdbx;
  synced: ArrayBuffer;
}

export interface KdbxVaultOptions {
  /**
   * NUR FUER TESTS: billigere KDF-Zielwerte, damit die Suite schnell bleibt. Die App setzt das nie;
   * ohne Angabe gilt immer `KDF_TARGET`.
   */
  testOnlyKdfTarget?: KdfStrength;
}

/** `foreign`: AES-KDF o.ae., bewusst in einem anderen Programm gewaehlt und deshalb nicht angefasst. */
export type KdfCheckResult = 'unchanged' | 'strengthened' | 'foreign';

/**
 * KeePass/KDBX-Vault fuer SSH Central.
 *
 * Sicherheits-Prinzipien:
 * - Nur diese Klasse beruehrt kdbxweb und damit Klartext-Secrets.
 * - Sie laeuft AUSSCHLIESSLICH im Main-Process (nie im sandboxed Renderer).
 * - Nach `lock()`/Auto-Lock werden Referenzen auf entschluesseltes Material verworfen.
 * - `db.credentials` haelt die Credentials fuer erneutes (Re-)Verschluesseln beim `save()`.
 *
 * Mehrere Geraete: Die Datei kann sich jederzeit von aussen aendern (Sync, zweites Geraet, KeePassXC).
 * Jede Aenderung laeuft deshalb ueber `mutate()`: Datei pruefen, fremde Aenderungen einmischen, erst
 * dann schreiben. Eine Datei, die sich nicht einmischen laesst, wird nie ueberschrieben.
 */
export class KdbxVault {
  private open: OpenVault | null = null;
  private _state: VaultState = 'no-vault';

  private readonly kdfTarget: KdfStrength;

  constructor(
    private readonly filePath: string,
    options: KdbxVaultOptions = {},
  ) {
    this.kdfTarget = options.testOnlyKdfTarget ?? KDF_TARGET;
  }

  get state(): VaultState {
    return this._state;
  }

  get isUnlocked(): boolean {
    return this._state === 'unlocked' && this.open !== null;
  }

  async exists(): Promise<boolean> {
    try {
      await fs.access(this.filePath);
      return true;
    } catch {
      return false;
    }
  }

  /** Erstellt eine neue, leere Vault-Datei und entsperrt sie direkt. */
  async create(masterPassword: string): Promise<void> {
    if (this.isUnlocked) {
      throw new VaultError(withErrorCode('Der Tresor ist bereits entsperrt.', 'vault.alreadyUnlocked'));
    }
    if (masterPassword.length < MIN_MASTER_PASSWORD_LENGTH) {
      throw new VaultError(
        withErrorCode(
          `Das Master-Passwort muss mindestens ${MIN_MASTER_PASSWORD_LENGTH} Zeichen lang sein.`,
          'vault.passwordTooShort',
          { count: MIN_MASTER_PASSWORD_LENGTH },
        ),
      );
    }
    await registerArgon2();

    await runExclusive(this.filePath, async () => {
      if ((await this.readFile()) !== undefined) {
        throw new VaultError(withErrorCode('Eine Datenbank mit diesem Namen existiert bereits.', 'vault.nameTaken'));
      }
      const db = kdbxweb.Kdbx.create(toCredentials(masterPassword), VAULT_NAME);
      // Argon2id-KDF statt Standard-AES-KDF (wesentlich schwerer zu brute-forcen).
      db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
      // Die Standardwerte von kdbxweb (1 MiB, 2 Durchlaeufe) sind viel zu schwach.
      raiseToTarget(db.header, this.kdfTarget);
      for (const group of db.getDefaultGroup().allGroups()) {
        normalizeNewTimes(group);
      }
      const data = await db.save();
      await this.replaceFile(data);
      this.adopt({ db, synced: data });
    });
  }

  /** Entsperrt eine bestehende Vault-Datei. Wirft VaultError bei falschem Passwort. */
  async unlock(masterPassword: string): Promise<void> {
    if (this.isUnlocked) {
      throw new VaultError(withErrorCode('Der Tresor ist bereits entsperrt.', 'vault.alreadyUnlocked'));
    }
    await registerArgon2();
    await runExclusive(this.filePath, async () => {
      const synced = await this.requireFile();
      let db: kdbxweb.Kdbx;
      try {
        db = await kdbxweb.Kdbx.load(synced.slice(0), toCredentials(masterPassword));
      } catch {
        // Kein Detail-Leak: internen Fehler nicht an den Renderer weiterreichen.
        throw new VaultError(
          withErrorCode('Das Master-Passwort ist falsch oder die Tresor-Datei ist beschädigt.', 'vault.unlockFailed'),
        );
      }
      this.adopt({ db, synced });
    });
  }

  /**
   * Hebt einen Tresor mit schwachen Argon2-Werten (bis 1.6.1-dev.106: 1 MiB, 2 Durchlaeufe) auf die
   * Mindeststaerke. Bei einem Fehler bleibt die Datei unveraendert und der Tresor mit den alten Werten
   * offen und speicherbar; der naechste Aufruf versucht es erneut.
   */
  async strengthenKdf(): Promise<KdfCheckResult> {
    return runExclusive(this.filePath, async () => {
      const open = this.requireOpen();
      if (!isArgon2(open.db.header)) {
        return 'foreign';
      }
      if (!isBelowTarget(open.db.header, this.kdfTarget)) {
        return 'unchanged';
      }
      return this.withRollback(open, async () => {
        const onDisk = await this.pullFromDisk(open, open.synced);
        // Ein anderes Geraet war schneller: nicht noch einmal schreiben (Konfliktkopien im Sync-Ordner).
        if (!raiseToTarget(open.db.header, this.kdfTarget)) {
          return 'unchanged';
        }
        await this.save(open, onDisk, true);
        return 'strengthened';
      });
    });
  }

  /** Verwirft entschluesseltes Material. Der Tresor ist danach wieder `locked` (bzw. `no-vault`). */
  lock(): void {
    if (this.open) {
      this.open = null;
      this._state = 'locked';
    }
    void this.exists().then((hasFile) => {
      // Inzwischen wieder entsperrt: Zustand nicht nachtraeglich ueberschreiben.
      if (!this.open) {
        this._state = hasFile ? 'locked' : 'no-vault';
      }
    });
  }

  async changeMasterPassword(currentPassword: string, newPassword: string): Promise<void> {
    if (!this.isUnlocked) {
      throw new VaultError(withErrorCode('Der Tresor muss entsperrt sein.', 'vault.locked'));
    }
    if (newPassword.length < MIN_MASTER_PASSWORD_LENGTH) {
      throw new VaultError(
        withErrorCode(
          `Das neue Master-Passwort muss mindestens ${MIN_MASTER_PASSWORD_LENGTH} Zeichen lang sein.`,
          'vault.passwordTooShort',
          { count: MIN_MASTER_PASSWORD_LENGTH },
        ),
      );
    }
    await registerArgon2();
    await runExclusive(this.filePath, async () => {
      const open = this.requireOpen();
      // Korrektheit des aktuellen Passworts pruefen, indem wir die Datei neu laden.
      const bytes = await this.requireFile();
      let disk: kdbxweb.Kdbx;
      try {
        disk = await kdbxweb.Kdbx.load(bytes.slice(0), toCredentials(currentPassword));
      } catch {
        throw new VaultError(withErrorCode('Das aktuelle Master-Passwort ist falsch.', 'vault.currentPasswordWrong'));
      }
      await this.withRollback(open, async () => {
        if (!isSameContent(bytes, open.synced)) {
          mergeDatabase(open.db, disk);
        }
        open.db.credentials = toCredentials(newPassword);
        open.db.meta.keyChanged = new Date();
        const isStrengthened = raiseToTarget(open.db.header, this.kdfTarget);
        await this.save(open, bytes, isStrengthened);
      });
    });
  }

  listEntries(): VaultEntry[] {
    const db = this.requireDb();
    const entries: VaultEntry[] = [];
    for (const group of db.groups) {
      // Die App-Settings-Gruppe ist KEIN Passwort-Eintrag und darf nicht in der Liste erscheinen.
      if (group.name === APP_SETTINGS_GROUP) {
        continue;
      }
      for (const entry of group.entries) {
        // Hosts sind keine Passwoerter, auch wenn sie jemand in KeePassXC hierher verschoben hat.
        if (!isHostEntry(entry)) {
          entries.push(this.toEntry(entry));
        }
      }
    }
    return entries;
  }

  async createEntry(fields: SecretFields): Promise<string> {
    return this.mutate((db) => {
      const entry = db.createEntry(db.getDefaultGroup());
      normalizeNewTimes(entry);
      this.applyFields(entry, fields);
      return entry.uuid.id;
    });
  }

  async updateEntry(id: string, fields: SecretFields): Promise<void> {
    await this.mutate((db) => {
      const entry = this.requireEntry(db, id);
      changeEntry(db, entry, () => this.applyFields(entry, fields));
    });
  }

  async deleteEntry(id: string): Promise<void> {
    await this.mutate((db) => removeEntry(db, this.requireEntry(db, id)));
  }

  /** Liefert ein einzelnes Secret-Feld eines Eintrags (Klartext, nur im Main-Process). */
  getSecret(id: string, key: keyof SecretFields): string | undefined {
    const db = this.requireDb();
    const entry = this.findEntry(db, id);
    if (!entry) {
      return undefined;
    }
    const value = entry.fields.get(this.toKeePassFieldName(key));
    return value === undefined ? undefined : typeof value === 'string' ? value : value.getText();
  }

  // ------------------------------------------------------------------ App-Settings

  /** Liest die App-VaultSettings (JSON) aus dem dedizierten KDBX-Eintrag. null, wenn keiner existiert. */
  async readSettings(): Promise<Record<string, unknown> | null> {
    return this.parseSettings(this.requireDb());
  }

  /**
   * Schreibt die App-VaultSettings (JSON) in den dedizierten KDBX-Eintrag und persistiert atomar. `change`
   * erhaelt den Stand inklusive der Aenderungen anderer Geraete (null: noch keine Settings) und liefert den neuen.
   */
  async writeSettings(change: (current: Record<string, unknown> | null) => Record<string, unknown>): Promise<void> {
    await this.mutate((db) => {
      const payload = kdbxweb.ProtectedValue.fromString(JSON.stringify(change(this.parseSettings(db))));
      const existing = this.findSettingsEntry(db);
      if (existing) {
        changeEntry(db, existing, () => existing.fields.set('Notes', payload));
        return;
      }
      const uuid = stableUuid(db, 'settings');
      const entry = db.createEntry(this.getOrCreateAppGroup(db));
      entry.uuid = uuid;
      normalizeNewTimes(entry);
      entry.fields.set('Title', kdbxweb.ProtectedValue.fromString(APP_SETTINGS_TITLE));
      entry.fields.set('Notes', payload);
    });
  }

  // ------------------------------------------------------------------ Hosts

  /** Alle lesbaren Hosts des Tresors. */
  listHosts(): HostRecord[] {
    return readHostRecords(this.requireDb());
  }

  countUnreadableHosts(): number {
    return countUnreadableHosts(this.requireDb());
  }

  /**
   * Speichert Hosts in EINEM Schreibvorgang. `build` erhaelt den Stand inklusive der Aenderungen
   * anderer Geraete und liefert nur die zu schreibenden Hosts (keine: es wird nicht gespeichert).
   * Ergebnis sind die IDs der gespeicherten Hosts; unlesbare Eintraege werden nicht ueberschrieben.
   */
  async saveHosts(build: (current: HostRecord[]) => HostRecord[]): Promise<string[]> {
    return this.mutate(
      (db) =>
        build(readHostRecords(db))
          .filter((record) => writeHostRecord(db, record, () => this.getOrCreateHostsGroup(db)))
          .map((record) => record.id),
      (saved) => saved.length > 0,
    );
  }

  /** Verschiebt einen Host in den Papierkorb. Unbekannte IDs sind kein Fehler. */
  async deleteHost(id: string): Promise<void> {
    await this.mutate(
      (db) => {
        const entries = findHostEntries(db, id);
        entries.forEach((entry) => removeEntry(db, entry));
        return entries.length;
      },
      (removed) => removed > 0,
    );
  }

  /** Zeitpunkt, zu dem ein Host in diesem Tresor geloescht wurde (undefined = nicht geloescht). */
  hostDeletedAt(id: string): number | undefined {
    return findHostDeletionTime(this.requireDb(), id);
  }

  /** true, wenn ein Eintrag dieser ID in diesem Tresor liegt oder lag (auch geloescht). */
  knowsEntry(id: string): boolean {
    return isKnownEntry(this.requireDb(), id);
  }

  private getOrCreateHostsGroup(db: kdbxweb.Kdbx): kdbxweb.KdbxGroup {
    const existing = this.findAppGroups(db)
      .flatMap((group) => group.groups)
      .find((group) => group.name === HOSTS_GROUP);
    if (existing) {
      return existing;
    }
    const uuid = stableUuid(db, 'hosts-group');
    const group = db.createGroup(this.getOrCreateAppGroup(db), HOSTS_GROUP);
    group.uuid = uuid;
    group.enableAutoType = false;
    normalizeNewTimes(group);
    return group;
  }

  // ------------------------------------------------------------------ App-Gruppe

  /** Nach einem Merge kann es mehrere App-Gruppen geben (von aelteren Versionen angelegt). */
  private findAppGroups(db: kdbxweb.Kdbx): kdbxweb.KdbxGroup[] {
    return db.getDefaultGroup().groups.filter((group) => group.name === APP_SETTINGS_GROUP);
  }

  private parseSettings(db: kdbxweb.Kdbx): Record<string, unknown> | null {
    const entry = this.findSettingsEntry(db);
    const text = entry && this.fieldText(entry, 'Notes');
    if (!text) {
      return null;
    }
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  /** Bei mehreren Settings-Eintraegen gilt der zuletzt geaenderte. */
  private findSettingsEntry(db: kdbxweb.Kdbx): kdbxweb.KdbxEntry | undefined {
    return this.findAppGroups(db)
      .flatMap((group) => group.entries)
      .filter((entry) => this.fieldText(entry, 'Title') === APP_SETTINGS_TITLE)
      .sort((a, b) => b.lastModTime - a.lastModTime)[0];
  }

  private getOrCreateAppGroup(db: kdbxweb.Kdbx): kdbxweb.KdbxGroup {
    const existing = this.findAppGroups(db)[0];
    if (existing) {
      return existing;
    }
    const uuid = stableUuid(db, 'app-group');
    const group = db.createGroup(db.getDefaultGroup(), APP_SETTINGS_GROUP);
    group.uuid = uuid;
    normalizeNewTimes(group);
    return group;
  }

  // ------------------------------------------------------------------ helpers

  /**
   * Der einzige Weg, den Tresor zu aendern. `change` laeuft auf dem Stand, der bereits alle
   * Aenderungen aus der Datei enthaelt, und muss bei einem Fehler VOR der ersten Aenderung werfen.
   * Schlaegt das Speichern fehl, gilt im Speicher wieder der zuletzt gespeicherte Stand.
   * `hasChanged` verneint fuer ein Ergebnis ohne Aenderung den Schreibvorgang.
   */
  private mutate<T>(change: (db: kdbxweb.Kdbx) => T, hasChanged: (result: T) => boolean = () => true): Promise<T> {
    return runExclusive(this.filePath, async () => {
      const open = this.requireOpen();
      return this.withRollback(open, async () => {
        const onDisk = await this.pullFromDisk(open, open.synced);
        const result = change(open.db);
        const isMerged = onDisk !== undefined && !isSameContent(onDisk, open.synced);
        if (hasChanged(result) || isMerged) {
          await this.save(open, onDisk);
        }
        return result;
      });
    });
  }

  private async withRollback<T>(open: OpenVault, action: () => Promise<T>): Promise<T> {
    const { credentials } = open.db;
    try {
      return await action();
    } catch (error) {
      try {
        open.db = await kdbxweb.Kdbx.load(open.synced.slice(0), credentials);
      } catch {
        // Der Stand im Speicher bleibt; die Datei auf der Platte ist unveraendert.
      }
      throw error;
    }
  }

  /** Mischt die Datei ein, falls sie nicht mehr dem Stand `known` entspricht. Liefert ihren Inhalt. */
  private async pullFromDisk(open: OpenVault, known: ArrayBuffer | undefined): Promise<ArrayBuffer | undefined> {
    const bytes = await this.readFile();
    if (bytes === undefined || isSameContent(bytes, known)) {
      return bytes;
    }
    let disk: kdbxweb.Kdbx;
    try {
      disk = await kdbxweb.Kdbx.load(bytes.slice(0), open.db.credentials);
    } catch (error) {
      const isKeyWrong = error instanceof kdbxweb.KdbxError && error.code === kdbxweb.Consts.ErrorCodes.InvalidKey;
      throw new VaultError(
        isKeyWrong
          ? withErrorCode(
              'Das Master-Passwort dieser Datenbank wurde an anderer Stelle geändert. Es wurde nichts gespeichert ' +
                'und nichts überschrieben. Bitte den Tresor sperren und mit dem neuen Passwort entsperren.',
              'vault.passwordChangedElsewhere',
            )
          : withErrorCode(
              'Die Tresor-Datei wurde von außen geändert und ist nicht lesbar (vielleicht läuft noch eine ' +
                'Synchronisierung). Es wurde nichts gespeichert und nichts überschrieben. Bitte später erneut versuchen.',
              'vault.fileUnreadableAfterChange',
            ),
        { cause: error },
      );
    }
    try {
      mergeDatabase(open.db, disk);
    } catch (error) {
      throw error instanceof VaultError
        ? error
        : new VaultError(
            withErrorCode(
              'Die Änderungen eines anderen Geräts konnten nicht zusammengeführt werden. Es wurde nichts ' +
                'gespeichert und nichts überschrieben.',
              'vault.mergeFailed',
            ),
            { cause: error },
          );
    }
    return bytes;
  }

  /**
   * Verschluesselt und schreibt. Aendert sich die Datei waehrenddessen, wird vorher erneut gemischt.
   * `shouldVerify` (nur bei neuen KDF-Werten, kostet eine weitere Ableitung) oeffnet das Ergebnis zur
   * Probe, bevor es die einzige lesbare Datei ersetzt.
   */
  private async save(open: OpenVault, onDisk: ArrayBuffer | undefined, shouldVerify = false): Promise<void> {
    let known = onDisk;
    for (let attempt = 0; attempt < MAX_SAVE_ATTEMPTS; attempt += 1) {
      const data = await open.db.save();
      if (shouldVerify) {
        await this.assertReadable(data, open.db.credentials);
      }
      const current = await this.pullFromDisk(open, known);
      if (current === undefined || isSameContent(current, known)) {
        await this.replaceFile(data);
        open.synced = data;
        open.db.removeLocalEditState();
        return;
      }
      known = current;
    }
    throw new VaultError(
      withErrorCode(
        'Die Tresor-Datei wird gerade laufend von außen geändert. Es wurde nichts gespeichert. Bitte erneut versuchen.',
        'vault.fileBusy',
      ),
    );
  }

  private async assertReadable(data: ArrayBuffer, credentials: kdbxweb.KdbxCredentials): Promise<void> {
    try {
      await kdbxweb.Kdbx.load(data.slice(0), credentials);
    } catch (error) {
      throw new VaultError(
        withErrorCode(
          'Der neu verschlüsselte Tresor ließ sich zur Probe nicht wieder öffnen. Die Datei wurde nicht ersetzt.',
          'vault.verifyFailed',
        ),
        { cause: error },
      );
    }
  }

  /** Dateiinhalt oder undefined, wenn es (noch) keine Datei gibt. */
  private async readFile(): Promise<ArrayBuffer | undefined> {
    try {
      const data = await fs.readFile(this.filePath);
      // In ein eigenstaendiges ArrayBuffer-Segment kopieren (kdbxweb erwartet ArrayBuffer).
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined;
      }
      throw new VaultError(withErrorCode('Die Tresor-Datei konnte nicht gelesen werden.', 'vault.readFailed'), {
        cause: error,
      });
    }
  }

  private async requireFile(): Promise<ArrayBuffer> {
    const bytes = await this.readFile();
    if (bytes === undefined) {
      throw new VaultError(withErrorCode('Keine Tresor-Datei gefunden.', 'vault.fileMissing'));
    }
    return bytes;
  }

  /** Ersetzt die Datei atomar (temporaere Datei + rename). */
  private async replaceFile(data: ArrayBuffer): Promise<void> {
    // Verknuepfte Datei (z.B. Symlink in einen Sync-Ordner): das Ziel ersetzen, nicht den Link.
    const target = await fs.realpath(this.filePath).catch(() => this.filePath);
    const tmpPath = `${target}.tmp`;
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(tmpPath, new Uint8Array(data), { flush: true });
      await renameWithRetry(tmpPath, target);
    } catch (error) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      const reason = (error as NodeJS.ErrnoException).code ?? 'unknown';
      throw new VaultError(
        withErrorCode(`Der Tresor konnte nicht gespeichert werden (${reason}).`, 'vault.saveFailed', { reason }),
        { cause: error },
      );
    }
  }

  private adopt(open: OpenVault): void {
    this.open = open;
    this._state = 'unlocked';
  }

  private requireOpen(): OpenVault {
    if (!this.open) {
      throw new VaultError(withErrorCode('Der Tresor ist nicht entsperrt.', 'vault.locked'));
    }
    return this.open;
  }

  private requireDb(): kdbxweb.Kdbx {
    return this.requireOpen().db;
  }

  /** Liest ein Entry-Feld sicher (kdbxweb liefert `ProtectedValue | string`). */
  private fieldText(entry: kdbxweb.KdbxEntry, name: string): string | undefined {
    const value = entry.fields.get(name);
    return value === undefined ? undefined : typeof value === 'string' ? value : value.getText();
  }

  private findEntry(db: kdbxweb.Kdbx, id: string): kdbxweb.KdbxEntry | undefined {
    for (const group of db.groups) {
      for (const entry of group.entries) {
        if (entry.uuid.equals(id) && !isHostEntry(entry)) {
          return entry;
        }
      }
    }
    return undefined;
  }

  private requireEntry(db: kdbxweb.Kdbx, id: string): kdbxweb.KdbxEntry {
    const entry = this.findEntry(db, id);
    if (!entry) {
      throw new VaultError(withErrorCode('Eintrag nicht gefunden.', 'vault.entryMissing'));
    }
    return entry;
  }

  private applyFields(entry: kdbxweb.KdbxEntry, fields: SecretFields): void {
    entry.fields.set('Title', kdbxweb.ProtectedValue.fromString(fields.title ?? 'SSH Host'));
    if (fields.userName !== undefined) {
      entry.fields.set('UserName', kdbxweb.ProtectedValue.fromString(fields.userName));
    }
    this.applyOptionalField(entry, 'Password', fields.password);
    this.applyOptionalField(entry, 'KeyData', fields.keyData);
    if (fields.notes !== undefined) {
      entry.fields.set('Notes', kdbxweb.ProtectedValue.fromString(fields.notes));
    }
  }

  /** Setzt ein optionales Feld; `null` loescht es (z.B. Key-Passphrase entfernen). */
  private applyOptionalField(entry: kdbxweb.KdbxEntry, name: string, value: string | null | undefined): void {
    if (value === undefined) {
      return;
    }
    if (value === null) {
      entry.fields.delete(name);
      return;
    }
    entry.fields.set(name, kdbxweb.ProtectedValue.fromString(value));
  }

  private toEntry(entry: kdbxweb.KdbxEntry): VaultEntry {
    const read = (name: string): string | undefined => {
      const value = entry.fields.get(name);
      return value === undefined ? undefined : typeof value === 'string' ? value : value.getText();
    };
    return {
      id: entry.uuid.id,
      fields: {
        title: read('Title'),
        userName: read('UserName'),
        password: read('Password'),
        keyData: read('KeyData'),
        notes: read('Notes'),
      },
    };
  }

  private toKeePassFieldName(key: keyof SecretFields): string {
    switch (key) {
      case 'userName':
        return 'UserName';
      case 'password':
        return 'Password';
      case 'keyData':
        return 'KeyData';
      case 'title':
        return 'Title';
      case 'notes':
        return 'Notes';
      default:
        return 'Notes';
    }
  }
}

function toCredentials(password: string): kdbxweb.KdbxCredentials {
  return new kdbxweb.Credentials(kdbxweb.ProtectedValue.fromString(password));
}

function isSameContent(a: ArrayBuffer, b: ArrayBuffer | undefined): boolean {
  return b !== undefined && Buffer.from(a).equals(Buffer.from(b));
}
