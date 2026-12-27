export interface AutoLockHooks {
  isUnlocked: () => boolean;
  /** Laufende Arbeit ohne Eingaben (SFTP-Transfers), die eine Sperre abbrechen wuerde. */
  isBusy: () => boolean;
  lock: () => void;
}

/** Sperrt den Tresor nach einer Frist ohne Aktivitaet. */
export class AutoLock {
  private timeoutMs = 15 * 60_000;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly hooks: AutoLockHooks) {}

  /** Setzt die Frist (0 = nie) und startet sie neu. */
  setMinutes(minutes: number): void {
    this.timeoutMs = minutes > 0 ? minutes * 60_000 : 0;
    this.start();
  }

  /** Startet die Frist neu; gesperrt oder bei "nie" laeuft kein Timer. */
  start(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.timeoutMs > 0 && this.hooks.isUnlocked()) {
      this.timer = setTimeout(() => this.expire(), this.timeoutMs);
    }
  }

  /** Verschiebt eine laufende Frist. Feuert bei jeder Mausbewegung, daher nur refresh() statt neuem Timer. */
  activity(): void {
    this.timer?.refresh();
  }

  private expire(): void {
    this.timer = null;
    if (!this.hooks.isUnlocked()) {
      return;
    }
    if (this.hooks.isBusy()) {
      this.start();
      return;
    }
    this.hooks.lock();
  }
}
