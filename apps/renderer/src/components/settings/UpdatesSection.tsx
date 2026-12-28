import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Typography from '@mui/material/Typography';
import { SETTING_DEFINITIONS_BY_KEY, type SettingDefinition, type SettingSection } from '@ssh-central/ipc-contracts';
import { useTranslation } from '../../i18n/useTranslation.js';
import { UpdateDialog } from '../../features/update/UpdateDialog.js';
import { PluginTokenSection } from './PluginTokenSection.js';
import { SettingSectionComponent } from './SettingSectionComponent.js';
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

const updatesSection: SettingSection = {
  id: 'updates',
  title: 'settings.section.updates',
  description: 'settings.section.updates.description',
  settings: [updateChannelDefinition],
};

interface UpdatesSectionProps {
  /** True, solange der umgebende User-Settings-Dialog offen ist. */
  active: boolean;
  defaultExpanded?: boolean;
}

/**
 * Einklappbarer Bereich "Updates" der geraeteweiten User-Settings: installierte Version,
 * Update-Kanal (Stable/Develop), Develop-Warnung und GitHub-Token fuer private Plugin-Repos. Nach dem Speichern mit geaendertem
 * Kanal wird einmalig ein Update-Check im neuen Kanal ausgeloest; das Ergebnis erscheint
 * im bestehenden `UpdateDialog`. Funktioniert ohne entsperrten Vault, da alle Daten in den
 * Geraete-Settings liegen.
 */
export function UpdatesSection({ active, defaultExpanded }: UpdatesSectionProps) {
  const { t } = useTranslation();
  const {
    draftChannel,
    setDraftChannel,
    isChecking,
    updateResult,
    clearUpdateResult,
    manualCheckStatus,
    latestVersion,
    save,
    checkForUpdates,
  } = useUpdateChannelSettings(active);
  const version = useInstalledVersion(active);

  return (
    <>
      <SettingSectionComponent
        section={updatesSection}
        values={{ updateChannel: draftChannel }}
        onChange={(_key, value) => setDraftChannel(value)}
        t={t}
        defaultExpanded={defaultExpanded}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minHeight: 40 }}>
          <Typography variant="body2" sx={{ fontWeight: 500, flex: 1 }}>
            {t('settings.version.installed')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {version ?? t('settings.version.unknown')}
          </Typography>
        </Box>

        {isDevelopChannel(draftChannel) && <Alert severity="warning">{t('settings.updateChannel.warning')}</Alert>}

        {manualCheckStatus === 'upToDate' && <Alert severity="success">{t('update.check.upToDate')}</Alert>}
        {manualCheckStatus === 'developBuild' && (
          <Alert severity="info">
            {t('update.check.developBuild')
              .replace('{current}', version ?? '')
              .replace('{latest}', latestVersion ?? '')}
          </Alert>
        )}
        {manualCheckStatus === 'error' && <Alert severity="error">{t('update.check.error')}</Alert>}

        <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>
          <Button
            variant="outlined"
            size="small"
            disabled={isChecking}
            startIcon={isChecking ? <CircularProgress size={16} color="inherit" /> : undefined}
            onClick={() => void checkForUpdates()}
          >
            {t('update.check.button')}
          </Button>
          <Button variant="contained" size="small" disabled={isChecking} onClick={() => void save()}>
            {t('action.save')}
          </Button>
        </Box>

        <PluginTokenSection />
      </SettingSectionComponent>
      {updateResult ? <UpdateDialog result={updateResult} onClose={clearUpdateResult} /> : null}
    </>
  );
}
