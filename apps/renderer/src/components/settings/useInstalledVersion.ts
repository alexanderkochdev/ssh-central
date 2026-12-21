import { useEffect, useState } from 'react';

/** Obergrenze fuer den Versions-Abruf, damit ein haengender IPC-Aufruf den Platzhalter nicht ewig stehen laesst. */
const VERSION_FETCH_TIMEOUT_MS = 5000;

/**
 * Laedt die installierte App-Version aus dem Main-Process (`app.getVersion()`), sobald
 * `active` true ist. Bei IPC-Fehler oder Timeout bleibt `null` (Anzeige-Platzhalter).
 */
export function useInstalledVersion(active: boolean): string | null {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      if (!cancelled) {
        setVersion(null);
      }
    }, VERSION_FETCH_TIMEOUT_MS);
    window.api.app
      .getVersion()
      .then((value) => {
        clearTimeout(timeout);
        if (!cancelled && !timedOut) {
          setVersion(value);
        }
      })
      .catch(() => {
        // Version ist nur eine Anzeige - bei einem IPC-Fehler bleibt der Platzhalter stehen.
        clearTimeout(timeout);
        if (!cancelled) {
          setVersion(null);
        }
      });
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [active]);

  return version;
}
