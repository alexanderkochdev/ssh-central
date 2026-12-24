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
