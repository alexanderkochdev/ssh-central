import log from 'electron-log';

/** Obergrenze gegen zyklische oder endlose `cause`-Ketten. */
const MAX_CAUSES = 10;

/** Beschreibt die `cause`-Kette eines Fehlers fuer das Protokoll (ohne den Fehler selbst). */
export function describeCauses(error: unknown): string[] {
  const causes: string[] = [];
  let cause = error instanceof Error ? error.cause : undefined;
  while (cause !== undefined && causes.length < MAX_CAUSES) {
    const code = (cause as NodeJS.ErrnoException | null)?.code;
    causes.push(`cause: ${code ? `[${code}] ` : ''}${cause instanceof Error ? cause.message : String(cause)}`);
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return causes;
}

/**
 * Haelt die technische Ursache fest (z.B. warum das native Argon2-Modul nicht laedt); der Renderer
 * bekommt nur die verstaendliche Meldung. Ohne Ursache (falsches Passwort) wird nichts protokolliert.
 */
export async function withCauseLogging<T>(action: Promise<T>): Promise<T> {
  try {
    return await action;
  } catch (error) {
    const causes = describeCauses(error);
    if (causes.length > 0) {
      log.error(`[vault] ${(error as Error).message}\n${causes.join('\n')}`);
    }
    throw error;
  }
}
