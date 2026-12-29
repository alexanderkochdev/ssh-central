import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import type { PluginUpdateStatus } from '@ssh-central/ipc-contracts';
import { availableUpdates, usePluginsStore, type UpdateCheckOutcome } from '../../store/plugins-store.js';
import type { TranslationKey } from '../../i18n/translations.js';
import { useTranslation } from '../../i18n/useTranslation.js';

interface CheckSummary {
  severity: 'success' | 'info' | 'warning' | 'error';
  textKey: TranslationKey;
}

/** Fasst eine Suche zusammen; ein Repo ohne Release ist kein Fehler. */
function summarizeCheck(outcome: UpdateCheckOutcome, updates: PluginUpdateStatus[]): CheckSummary | null {
  if (outcome === 'idle') return null;
  if (outcome === 'failed') return { severity: 'error', textKey: 'plugins.updates.failed' };
  if (updates.some(({ error }) => error && error !== 'noRelease')) {
    return { severity: 'warning', textKey: 'plugins.updates.partial' };
  }
  return availableUpdates(updates).length > 0
    ? { severity: 'info', textKey: 'plugins.updates.available' }
    : { severity: 'success', textKey: 'plugins.updates.none' };
}

/** Manuelle Suche nach Plugin-Updates mit Gesamtergebnis; Einzelheiten stehen beim Plugin. */
export function PluginUpdateCheck() {
  const { t } = useTranslation();
  const { checkUpdates, checking, manualCheck, task, updates } = usePluginsStore();
  const summary = checking ? null : summarizeCheck(manualCheck, updates);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Button
        variant="outlined"
        size="small"
        disabled={checking || task !== null}
        startIcon={checking ? <CircularProgress size={16} color="inherit" /> : undefined}
        onClick={() => void checkUpdates()}
        sx={{ alignSelf: 'flex-start' }}
      >
        {t('plugins.updates.check')}
      </Button>
      {summary && <Alert severity={summary.severity}>{t(summary.textKey)}</Alert>}
    </Box>
  );
}
