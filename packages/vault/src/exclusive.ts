const tails = new Map<string, Promise<void>>();

/**
 * Fuehrt Zugriffe auf dieselbe Datei prozessweit streng nacheinander aus - auch ueber mehrere
 * Tresor-Instanzen hinweg (nach Wechsel/Sperren kann noch ein Speichervorgang laufen).
 */
export function runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const result = (tails.get(key) ?? Promise.resolve()).then(task);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) {
      tails.delete(key);
    }
  });
  return result;
}

/** Wartet auf alle laufenden Zugriffe. `undefined`, wenn gerade keiner laeuft. */
export function pendingVaultAccess(): Promise<void> | undefined {
  return tails.size === 0 ? undefined : Promise.all(tails.values()).then(() => undefined);
}
