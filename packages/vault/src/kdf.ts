import * as kdbxweb from 'kdbxweb';

/** Kostenparameter von Argon2. KDBX speichert den Speicher in BYTES, das Paket `argon2` erwartet KiB. */
export interface KdfStrength {
  readonly memoryBytes: number;
  readonly iterations: number;
  readonly parallelism: number;
}

/**
 * Mindeststaerke fuer jeden Tresor: Argon2id mit 256 MiB, 3 Durchlaeufen und 4 Bahnen.
 *
 * Untere Referenz ist die zweite Empfehlung aus RFC 9106 (64 MiB, t=3, p=4). Der vierfache Speicher
 * verteuert das Raten auf Grafikkarten und kostet beim Entsperren etwa eine halbe Sekunde. Der Wert ist
 * bewusst fest: Die Datei wandert zwischen Geraeten, eine Kalibrierung je Geraet wuerde schwanken.
 */
export const KDF_TARGET: KdfStrength = Object.freeze({
  memoryBytes: 256 * 1024 * 1024,
  iterations: 3,
  parallelism: 4,
});

type Header = kdbxweb.Kdbx['header'];

const { ValueType } = kdbxweb.VarDictionary;
const { KdfId } = kdbxweb.Consts;

/** Feldnamen der KDF-Parameter im Dateikopf von KDBX 4. */
const MEMORY = 'M';
const ITERATIONS = 'I';
const PARALLELISM = 'P';
const ARGON2_VERSION = 'V';
const AES_ROUNDS = 'R';

function readKdfId(header: Header): string | undefined {
  const uuid = header.kdfParameters?.get('$UUID');
  return uuid instanceof ArrayBuffer ? Buffer.from(uuid).toString('base64') : undefined;
}

/** true fuer Argon2d und Argon2id. AES-KDF (auch jedes KDBX 3) wurde bewusst anderswo gewaehlt. */
export function isArgon2(header: Header): boolean {
  const id = readKdfId(header);
  return id === KdfId.Argon2id || id === KdfId.Argon2d;
}

function readNumber(header: Header, key: string): number {
  return Number(header.kdfParameters?.get(key) ?? 0);
}

function raiseTo(header: Header, key: string, type: number, minimum: number): void {
  if (readNumber(header, key) < minimum) {
    const value = type === ValueType.UInt64 ? kdbxweb.Int64.from(minimum) : minimum;
    header.kdfParameters!.set(key, type, value);
  }
}

function raiseStrength(header: Header, strength: KdfStrength): void {
  raiseTo(header, MEMORY, ValueType.UInt64, strength.memoryBytes);
  raiseTo(header, ITERATIONS, ValueType.UInt64, strength.iterations);
  raiseTo(header, PARALLELISM, ValueType.UInt32, strength.parallelism);
}

/**
 * true, wenn Speicher oder Durchlaeufe unter dem Ziel liegen. Die Bahnen allein sind kein Grund: Sie
 * aendern nicht den Rechenaufwand eines Rateversuchs, sondern nur, wie gut er sich auf Kerne verteilt.
 */
export function isBelowTarget(header: Header, target: KdfStrength): boolean {
  return (
    isArgon2(header) &&
    (readNumber(header, MEMORY) < target.memoryBytes || readNumber(header, ITERATIONS) < target.iterations)
  );
}

/**
 * Hebt jeden Wert mindestens auf das Ziel, senkt nie einen und behaelt die Variante (d/id). Die Bahnen
 * steigen dabei mit, sonst wuerde das Entsperren bei 256 MiB auf einer Bahn unnoetig lange dauern.
 * Liefert false, wenn nichts zu tun ist (stark genug oder kein Argon2).
 */
export function raiseToTarget(header: Header, target: KdfStrength): boolean {
  if (!isBelowTarget(header, target)) {
    return false;
  }
  raiseStrength(header, target);
  return true;
}

/**
 * Uebernimmt beim Zusammenfuehren den Dateikopf von `disk` (Format, Verschluesselung, KDF), schwaecht
 * die KDF dabei aber nie: Bei Argon2 gilt je Wert der staerkere, und Argon2 weicht nie AES-KDF. So kann
 * weder eine aeltere App noch ein zweites Geraet eine Verstaerkung rueckgaengig machen.
 */
export function adoptHeader(local: kdbxweb.Kdbx, disk: kdbxweb.Kdbx): void {
  const own = local.header;
  if (isArgon2(own) && !isArgon2(disk.header)) {
    return;
  }
  local.header = disk.header;
  if (isArgon2(own)) {
    raiseStrength(local.header, {
      memoryBytes: readNumber(own, MEMORY),
      iterations: readNumber(own, ITERATIONS),
      parallelism: readNumber(own, PARALLELISM),
    });
    raiseTo(local.header, ARGON2_VERSION, ValueType.UInt32, readNumber(own, ARGON2_VERSION));
  } else if (!isArgon2(disk.header)) {
    raiseAesRounds(local.header, readAesRounds(own));
  }
}

/** KDBX 4 fuehrt die Runden in den KDF-Parametern, KDBX 3 in einem eigenen Feld. */
function readAesRounds(header: Header): number {
  return header.kdfParameters ? readNumber(header, AES_ROUNDS) : (header.keyEncryptionRounds ?? 0);
}

function raiseAesRounds(header: Header, minimum: number): void {
  if (header.kdfParameters) {
    raiseTo(header, AES_ROUNDS, ValueType.UInt64, minimum);
  } else {
    header.keyEncryptionRounds = Math.max(readAesRounds(header), minimum);
  }
}
