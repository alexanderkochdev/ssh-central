import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AutoLock } from '../src/main/services/auto-lock.js';

const MINUTE = 60_000;

function makeAutoLock() {
  const state = { unlocked: true, busy: false };
  const lock = vi.fn(() => {
    state.unlocked = false;
  });
  const autoLock = new AutoLock({ isUnlocked: () => state.unlocked, isBusy: () => state.busy, lock });
  return { autoLock, lock, state };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('AutoLock', () => {
  it('sperrt ohne Aktivitaet puenktlich und nur einmal', () => {
    const { autoLock, lock } = makeAutoLock();
    autoLock.setMinutes(5);

    vi.advanceTimersByTime(5 * MINUTE - 1);
    expect(lock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Aktivitaet verschiebt die Sperre um die volle Frist', () => {
    const { autoLock, lock } = makeAutoLock();
    autoLock.setMinutes(5);

    vi.advanceTimersByTime(4 * MINUTE);
    autoLock.activity();
    vi.advanceTimersByTime(5 * MINUTE - 1);
    expect(lock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(lock).toHaveBeenCalledTimes(1);
  });

  it('sperrt nicht, solange Transfers laufen, danach schon', () => {
    const { autoLock, lock, state } = makeAutoLock();
    state.busy = true;
    autoLock.setMinutes(5);

    vi.advanceTimersByTime(15 * MINUTE);
    expect(lock).not.toHaveBeenCalled();

    state.busy = false;
    vi.advanceTimersByTime(5 * MINUTE);
    expect(lock).toHaveBeenCalledTimes(1);
  });

  it('0 = nie: beendet eine laufende Frist, auch Aktivitaet startet keine', () => {
    const { autoLock, lock } = makeAutoLock();
    autoLock.setMinutes(5);
    autoLock.setMinutes(0);
    autoLock.activity();

    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60 * MINUTE);
    expect(lock).not.toHaveBeenCalled();
  });

  it('gesperrt laeuft kein Timer; nach dem Entsperren startet start() ihn', () => {
    const { autoLock, lock, state } = makeAutoLock();
    state.unlocked = false;
    autoLock.setMinutes(5);
    autoLock.activity();
    expect(vi.getTimerCount()).toBe(0);

    state.unlocked = true;
    autoLock.start();
    vi.advanceTimersByTime(5 * MINUTE);
    expect(lock).toHaveBeenCalledTimes(1);
  });

  it('meldet keine Auto-Sperre, wenn der Tresor vorher von Hand gesperrt wurde', () => {
    const { autoLock, lock, state } = makeAutoLock();
    autoLock.setMinutes(5);
    state.unlocked = false;

    vi.advanceTimersByTime(5 * MINUTE);
    expect(lock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
