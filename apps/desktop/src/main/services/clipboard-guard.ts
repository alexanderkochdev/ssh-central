/**
 * Clipboard-Guard im Main-Process: kopiert ein Vault-Secret in die Zwischenablage und leert
 * sie nach der konfigurierten Frist wieder, sofern noch derselbe Wert darin liegt.
 * Wird fuer Secrets genutzt, die den Renderer nie verlassen (z.B. private SSH-Keys).
 */

export interface ClipboardPort {
  readText(): string;
  writeText(text: string): void;
}

export interface TimerPort {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const nativeTimer: TimerPort = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class ClipboardGuard {
  private timer: unknown = undefined;
  private guardedValue = '';

  constructor(
    private readonly clipboard: ClipboardPort,
    private readonly timers: TimerPort = nativeTimer,
  ) {}

  /** Schreibt den Wert und startet den Auto-Clear-Timer (delay <= 0 = nie leeren). */
  copy(value: string, clearAfterMs: number): void {
    this.clipboard.writeText(value);
    this.guardedValue = value;
    this.dispose();
    if (clearAfterMs > 0) {
      this.timer = this.timers.setTimeout(() => this.expire(), clearAfterMs);
    }
  }

  private expire(): void {
    this.timer = undefined;
    try {
      if (this.clipboard.readText() === this.guardedValue) {
        this.clipboard.writeText('');
      }
    } catch {
      // Zwischenablage nicht verfuegbar: Secret bleibt bewusst unbewacht, kein Absturz.
    }
  }

  /** Entfernt einen laufenden Timer (z.B. beim Sperren des Tresors). */
  dispose(): void {
    if (this.timer !== undefined) {
      this.timers.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * Stoppt die Bewachung und entfernt den bewachten Wert sofort aus der Zwischenablage,
   * sofern dort noch derselbe Wert liegt (z.B. beim Sperren des Tresors).
   */
  clear(): void {
    this.dispose();
    const value = this.guardedValue;
    this.guardedValue = '';
    if (!value) {
      return;
    }
    try {
      if (this.clipboard.readText() === value) {
        this.clipboard.writeText('');
      }
    } catch {
      // Zwischenablage nicht verfuegbar: kein Absturz, Timer ist bereits gestoppt.
    }
  }
}
