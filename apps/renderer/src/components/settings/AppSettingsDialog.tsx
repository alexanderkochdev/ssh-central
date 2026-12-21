import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import {
  SETTING_DEFINITIONS_BY_KEY,
  type SettingDefinition,
  type UpdateChannel,
  type UpdateCheckResult,
} from '@ssh-central/ipc-contracts';
import { useTranslation } from '../../i18n/useTranslation.js';
import { useSettingsStore } from '../../store/settings-store.js';
import { UpdateDialog } from '../../features/update/UpdateDialog.js';
import { SettingComponent } from './SettingComponent.js';
import { isDevelopChannel, parseUpdateChannel, shouldCheckForUpdate } from './app-settings.js';

/** Die Update-Kanal-Definition kommt aus dem gemeinsamen Schema (ipc-contracts). */
function resolveUpdateChannelDefinition(): SettingDefinition {
  const definition = SETTING_DEFINITIONS_BY_KEY.get('updateChannel');
  if (!definition) {
    throw new Error('SettingDefinition "updateChannel" fehlt im Schema.');
  }
  return definition;
}

const updateChannelDefinition = resolveUpdateChannelDefinition();

/** Obergrenze fuer den Versions-Abruf, damit ein haengender IPC-Aufruf den Platzhalter nicht ewig stehen laesst. */
const VERSION_FETCH_TIMEOUT_MS = 5000;

interface AppSettingsDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Allgemeines Einstellungsfenster: installierte Version (schreibgeschuetzt, aus dem
 * Main-Process) und Update-Kanal (Stable/Develop, geraeteweit). Nach dem Speichern mit
 * geaendertem Kanal wird einmalig sofort ein Update-Check im neuen Kanal ausgeloest; das
 * Ergebnis erscheint wie beim Start-Check im bestehenden `UpdateDialog`.
 */
export function AppSettingsDialog({ open, onClose }: AppSettingsDialogProps) {
  const { t } = useTranslation();
  const storedChannel = useSettingsStore((state) => state.user.updateChannel);
  const setUser = useSettingsStore((state) => state.setUser);
  const [draftChannel, setDraftChannel] = useState<UpdateChannel>(parseUpdateChannel(storedChannel));
  const [version, setVersion] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);

  // Beim Oeffnen den gespeicherten Stand als Entwurf uebernehmen (Abbrechen verwirft ihn).
  useEffect(() => {
    if (open) {
      setDraftChannel(parseUpdateChannel(storedChannel));
    }
  }, [open, storedChannel]);

  // Installierte Version kommt aus dem Main-Process (`app.getVersion()`), nicht aus dem Build.
  useEffect(() => {
    if (!open) {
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
  }, [open]);

  async function handleSave() {
    const previousChannel = parseUpdateChannel(storedChannel);
    const nextChannel = parseUpdateChannel(draftChannel);

    // Entwurf immer persistieren; der Update-Check laeuft nur bei tatsaechlicher Aenderung.
    setUser({ updateChannel: nextChannel });

    if (shouldCheckForUpdate(previousChannel, nextChannel)) {
      setIsChecking(true);
      try {
        const result = await window.api.update.checkNow();
        if (result.available && result.latest) {
          setUpdateResult(result);
        }
      } catch {
        // Offline/API-Fehler -> still bleiben (wie beim Update-Check beim App-Start).
      } finally {
        setIsChecking(false);
      }
    }
    onClose();
  }

  return (
    <>
      <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
        <DialogTitle>{t('settings.title')}</DialogTitle>
        <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 600, mb: 1 }}>
              {t('settings.section.version')}
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minHeight: 40 }}>
              <Typography variant="body2" sx={{ fontWeight: 500, flex: 1 }}>
                {t('settings.version.installed')}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {version ?? t('settings.version.unknown')}
              </Typography>
            </Box>
          </Box>

          <Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 600, mb: 1 }}>
              {t('settings.section.updates')}
            </Typography>
            <SettingComponent
              definition={updateChannelDefinition}
              value={draftChannel}
              onChange={(value) => setDraftChannel(parseUpdateChannel(value))}
              t={t}
            />
            {isDevelopChannel(draftChannel) && (
              <Alert severity="warning" sx={{ mt: 2 }}>
                {t('settings.updateChannel.warning')}
              </Alert>
            )}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={isChecking}>
            {t('action.cancel')}
          </Button>
          <Button variant="contained" onClick={() => void handleSave()} disabled={isChecking}>
            {t('action.save')}
          </Button>
        </DialogActions>
      </Dialog>
      {updateResult ? <UpdateDialog result={updateResult} onClose={() => setUpdateResult(null)} /> : null}
    </>
  );
}
