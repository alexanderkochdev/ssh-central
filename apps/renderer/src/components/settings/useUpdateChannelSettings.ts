import { useEffect, useRef, useState } from 'react';
import type { UpdateChannel, UpdateCheckResult } from '@ssh-central/ipc-contracts';
import { useSettingsStore } from '../../store/settings-store.js';
import { parseUpdateChannel, shouldCheckForUpdate } from './app-settings.js';

/** Ergebnis einer manuell ausgeloesten Update-Pruefung (nur relevant, wenn kein Update verfuegbar ist). */
export type ManualUpdateCheckStatus = 'idle' | 'upToDate' | 'developBuild' | 'error';

interface UpdateChannelSettingsState {
  /** Lokaler Entwurf; wird erst beim Speichern persistiert. */
  draftChannel: UpdateChannel;
  setDraftChannel: (value: unknown) => void;
  isChecking: boolean;
  updateResult: UpdateCheckResult | null;
  clearUpdateResult: () => void;
  /** Ergebnis der letzten manuellen Pruefung (Update verfuegbar erscheint stattdessen im UpdateDialog). */
  manualCheckStatus: ManualUpdateCheckStatus;
  /** Neueste Version im geprueften Kanal (Text zu 'developBuild'). */
  latestVersion: string | null;
  /**
   * Persistiert den Entwurf und loest bei Kanalwechsel genau einen Update-Check aus.
   * Liefert das Promise des laufenden Checks oder null, wenn keiner gestartet wurde.
   */
  save: () => Promise<void> | null;
  /**
   * Manuelle Update-Pruefung im gewaehlten Kanal (wird vorher gespeichert). Sperrt parallele Pruefungen;
   * liefert das Promise des laufenden Checks oder null, wenn bereits eine Pruefung laeuft.
   */
  checkForUpdates: () => Promise<void> | null;
}

/** Bei verfuegbarem Update erscheint der UpdateDialog, dann bleibt der Status 'idle'. */
function toManualStatus(result: UpdateCheckResult, channel: UpdateChannel): ManualUpdateCheckStatus {
  if (!result.latest) {
    // Der Main-Process meldet Netz-/API-Fehler nicht als Fehler, sondern ohne Version.
    return 'error';
  }
  if (result.available) {
    return 'idle';
  }
  // Ein Develop-Build kann hoeher zaehlen als das neueste Stable, ist aber keines.
  return channel === 'stable' && result.current.includes('-dev.') ? 'developBuild' : 'upToDate';
}

/**
 * Gemeinsame Logik fuer die Update-Kanal-Einstellungen: Der Main-Process spiegelt den
 * effektiven Kanal (inkl. Standard Dev bei Dev-Builds) in den Settings-Store. Aenderungen
 * werden als Entwurf gehalten und erst beim Speichern persistiert; nur bei tatsaechlicher
 * Aenderung laeuft ein sofortiger Update-Check im neuen Kanal.
 *
 * Zusaetzlich gibt es eine manuelle Pruefung, die das Ergebnis sichtbar macht: Update
 * verfuegbar (UpdateDialog), aktuell oder Fehler. Parallele Pruefungen sind ausgeschlossen.
 */
export function useUpdateChannelSettings(active: boolean): UpdateChannelSettingsState {
  const storedChannel = useSettingsStore((state) => state.user.updateChannel);
  const setUser = useSettingsStore((state) => state.setUser);
  const [draftChannel, setDraftChannelState] = useState<UpdateChannel>(parseUpdateChannel(storedChannel));
  const [isChecking, setIsChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [manualCheckStatus, setManualCheckStatus] = useState<ManualUpdateCheckStatus>('idle');
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  // Ref verhindert parallele Pruefungen auch dann, wenn der State-Update noch aussteht.
  const checkingRef = useRef(false);

  // Beim Oeffnen den gespeicherten Stand als Entwurf uebernehmen (Abbrechen verwirft ihn).
  useEffect(() => {
    if (active) {
      setDraftChannelState(parseUpdateChannel(storedChannel));
    }
  }, [active, storedChannel]);

  function setDraftChannel(value: unknown): void {
    setDraftChannelState(parseUpdateChannel(value));
    setManualCheckStatus('idle');
  }

  function runCheck(): Promise<UpdateCheckResult> | null {
    if (checkingRef.current) {
      return null;
    }
    checkingRef.current = true;
    setIsChecking(true);
    return window.api.update
      .checkNow()
      .then((result) => {
        if (result.available && result.latest) {
          setUpdateResult(result);
        }
        return result;
      })
      .finally(() => {
        checkingRef.current = false;
        setIsChecking(false);
      });
  }

  function save(): Promise<void> | null {
    const previousChannel = parseUpdateChannel(storedChannel);
    const nextChannel = parseUpdateChannel(draftChannel);

    // Entwurf immer persistieren; der Update-Check laeuft nur bei tatsaechlicher Aenderung.
    setUser({ updateChannel: nextChannel });

    if (!shouldCheckForUpdate(previousChannel, nextChannel)) {
      return null;
    }
    setManualCheckStatus('idle');
    // Offline/API-Fehler -> still bleiben (wie beim Update-Check beim App-Start).
    return (
      runCheck()?.then(
        () => undefined,
        () => undefined,
      ) ?? null
    );
  }

  function checkForUpdates(): Promise<void> | null {
    if (checkingRef.current) {
      return null;
    }
    setUpdateResult(null);
    setManualCheckStatus('idle');
    if (shouldCheckForUpdate(parseUpdateChannel(storedChannel), draftChannel)) {
      setUser({ updateChannel: draftChannel });
    }
    const pending = runCheck();
    if (!pending) {
      return null;
    }
    return pending.then(
      (result) => {
        setLatestVersion(result.latest);
        setManualCheckStatus(toManualStatus(result, draftChannel));
      },
      () => {
        setManualCheckStatus('error');
      },
    );
  }

  return {
    draftChannel,
    setDraftChannel,
    isChecking,
    updateResult,
    clearUpdateResult: () => setUpdateResult(null),
    manualCheckStatus,
    latestVersion,
    save,
    checkForUpdates,
  };
}
