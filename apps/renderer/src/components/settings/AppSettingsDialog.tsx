import Box from '@mui/material/Box';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { SETTING_DEFINITIONS_BY_KEY, type SettingDefinition } from '@ssh-central/ipc-contracts';
import { useTranslation } from '../../i18n/useTranslation.js';
import { UpdateDialog } from '../../features/update/UpdateDialog.js';
import { SettingComponent } from './SettingComponent.js';
import { isDevelopChannel } from './app-settings.js';
import { useInstalledVersion } from './useInstalledVersion.js';
import { useUpdateChannelSettings } from './useUpdateChannelSettings.js';

/** Die Update-Kanal-Definition kommt aus dem gemeinsamen Schema (ipc-contracts). */
function resolveUpdateChannelDefinition(): SettingDefinition {
  const definition = SETTING_DEFINITIONS_BY_KEY.get('updateChannel');
  if (!definition) {
    throw new Error('SettingDefinition "updateChannel" fehlt im Schema.');
  }
  return definition;
}

const updateChannelDefinition = resolveUpdateChannelDefinition();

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
  const { draftChannel, setDraftChannel, isChecking, updateResult, clearUpdateResult, save } =
    useUpdateChannelSettings(open);
  const version = useInstalledVersion(open);

  function handleSave() {
    const pendingCheck = save();
    if (pendingCheck) {
      void pendingCheck.then(onClose);
    } else {
      onClose();
    }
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
              onChange={(value) => setDraftChannel(value)}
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
          <Button variant="contained" onClick={handleSave} disabled={isChecking}>
            {t('action.save')}
          </Button>
        </DialogActions>
      </Dialog>
      {updateResult ? <UpdateDialog result={updateResult} onClose={clearUpdateResult} /> : null}
    </>
  );
}
