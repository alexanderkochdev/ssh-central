import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { PluginInfo } from '@ssh-central/ipc-contracts';
import { usePluginsStore } from '../../store/plugins-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { PluginErrorAlert } from './PluginErrorAlert.js';

interface PluginSourceProps {
  plugin: PluginInfo;
}

/** Update-Quelle eines Plugins mit Update-Knopf bzw. dem Grund, warum es keinen gibt. */
export function PluginSource({ plugin }: PluginSourceProps) {
  const { t } = useTranslation();
  const { updates, task, preview, failure, updatePlugin } = usePluginsStore();
  const { name, repo } = plugin;
  const status = updates.find((entry) => entry.name === name);
  const isUpdating = task?.kind === 'update' && task.name === name;
  const updateFailure = failure?.kind === 'update' && failure.name === name && !preview ? failure.code : null;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, pl: 2, pr: 1, py: 0.5 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 32 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>
          {repo ? (
            <>
              {t('plugins.source')}{' '}
              <Link
                component="button"
                type="button"
                variant="caption"
                onClick={() => window.api.update.open(`https://github.com/${repo}`)}
              >
                {repo}
              </Link>
            </>
          ) : (
            t('plugins.source.none')
          )}
        </Typography>
        {status?.available && status.latest && (
          <Button
            size="small"
            variant="contained"
            disabled={task !== null || preview !== null}
            startIcon={isUpdating ? <CircularProgress size={14} color="inherit" /> : undefined}
            aria-label={`${name}: ${t('plugins.update.toVersion').replace('{version}', status.latest)}`}
            onClick={() => void updatePlugin(name)}
          >
            {isUpdating
              ? t('plugins.update.running')
              : t('plugins.update.toVersion').replace('{version}', status.latest)}
          </Button>
        )}
      </Box>
      {updateFailure ? (
        <PluginErrorAlert code={updateFailure} />
      ) : (
        status?.error && (
          <Typography
            variant="caption"
            sx={{ color: status.error === 'noRelease' ? 'text.secondary' : 'warning.main' }}
          >
            {/* Die Suche laedt kein Paket; dieser Code meldet hier einen falsch benannten Plugin-Ordner. */}
            {status.error === 'invalidPackage'
              ? t('plugins.updates.misplaced').replace('{name}', name)
              : t(`plugins.error.${status.error}`)}
          </Typography>
        )
      )}
    </Box>
  );
}
