import { describe, it, expect, vi } from 'vitest';
import { ClipboardGuard, type ClipboardPort, type TimerPort } from '../src/main/services/clipboard-guard.js';

function makePorts(initial = '') {
  let value = initial;
  const clipboard: ClipboardPort = {
    readText: () => value,
    writeText: vi.fn((text: string) => {
      value = text;
    }),
  };
  const timers: TimerPort = {
    setTimeout: vi.fn(() => 1),
    clearTimeout: vi.fn(),
  };
  return { clipboard, timers, read: () => value };
}

describe('ClipboardGuard (Main)', () => {
  it('kopiert den Wert und leert die Zwischenablage nach Ablauf der Frist', () => {
    const { clipboard, timers, read } = makePorts();
    const guard = new ClipboardGuard(clipboard, timers);

    guard.copy('SECRET', 10_000);
    expect(read()).toBe('SECRET');
    const callback = (timers.setTimeout as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as () => void;
    expect(timers.setTimeout).toHaveBeenCalledWith(callback, 10_000);

    callback();
    expect(read()).toBe('');
  });

  it('leert die Zwischenablage nicht, wenn der User inzwischen etwas anderes kopiert hat', () => {
    const { clipboard, timers, read } = makePorts();
    const guard = new ClipboardGuard(clipboard, timers);

    guard.copy('SECRET', 10_000);
    clipboard.writeText('ANDERES');
    const callback = (timers.setTimeout as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as () => void;
    callback();
    expect(read()).toBe('ANDERES');
  });

  it('startet keinen Timer bei 0 und raeumt den Timer ueber dispose ab', () => {
    const { clipboard, timers } = makePorts();
    const guard = new ClipboardGuard(clipboard, timers);

    guard.copy('SECRET', 0);
    expect(timers.setTimeout).not.toHaveBeenCalled();

    guard.copy('SECRET', 5000);
    guard.dispose();
    expect(timers.clearTimeout).toHaveBeenCalledWith(1);
  });

  it('clear stoppt die Bewachung und leert die Zwischenablage sofort', () => {
    const { clipboard, timers, read } = makePorts();
    const guard = new ClipboardGuard(clipboard, timers);

    guard.copy('SECRET', 10_000);
    guard.clear();
    expect(read()).toBe('');
    expect(timers.clearTimeout).toHaveBeenCalledWith(1);
  });

  it('clear laesst einen inzwischen anders belegten Clipboard unveraendert', () => {
    const { clipboard, timers, read } = makePorts();
    const guard = new ClipboardGuard(clipboard, timers);

    guard.copy('SECRET', 10_000);
    clipboard.writeText('ANDERES');
    guard.clear();
    expect(read()).toBe('ANDERES');
  });
});
