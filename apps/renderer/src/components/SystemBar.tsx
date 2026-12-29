import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { SystemStats } from '@ssh-central/ipc-contracts';
import { useTranslation } from '../i18n/useTranslation.js';

const POLL_MS = 2000;

/** Kleine Statusleiste am unteren Rand des Main-Fensters: eigener CPU/RAM/Disk + Netzwerk. */
export function SystemBar() {
  const { t } = useTranslation();
  const [stats, setStats] = useState<SystemStats | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const next = await window.api.system.getStats();
        if (alive) {
          setStats(next);
        }
      } catch {
        // Statistik nicht verfügbar -> Leiste bleibt leer.
      }
    };
    void tick();
    const id = setInterval(() => void tick(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (!stats) {
    return null;
  }

  return (
    <Box
      component="footer"
      sx={{
        display: 'flex',
        gap: 2,
        alignItems: 'center',
        px: 2,
        py: 0.5,
        borderTop: 1,
        borderColor: 'divider',
        bgcolor: 'background.paper',
        fontSize: 12,
        fontFamily: 'monospace',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        flexShrink: 0,
      }}
    >
      <Typography component="span" variant="inherit" title={t('system.cpu')}>
        {t('system.cpuValue', { percent: stats.cpu.appPercent })}
      </Typography>
      <Typography component="span" variant="inherit" title={t('system.ram')}>
        {t('system.ramValue', { megabytes: stats.memory.appRssMb })}
      </Typography>
      {stats.gpu.name && (
        <Typography component="span" variant="inherit" title={stats.gpu.name}>
          {t('system.gpu')} {stats.gpu.name}
        </Typography>
      )}
      <Typography component="span" variant="inherit" title={t('system.disk')}>
        {t('system.diskValue', { megabytes: stats.disk.appDataMb })}
      </Typography>
      <Typography component="span" variant="inherit" title={t('system.network')}>
        {t('system.networkValue', { down: stats.network.downKbps, up: stats.network.upKbps })}
      </Typography>
      <Typography component="span" variant="inherit" title={t('system.latency')}>
        {stats.network.latencyMs != null
          ? t('system.latencyValue', { milliseconds: stats.network.latencyMs })
          : t('system.latencyUnknown')}
      </Typography>
    </Box>
  );
}
