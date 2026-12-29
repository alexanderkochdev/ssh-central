import { useCallback, useEffect, useRef, useState } from 'react';
import Typography from '@mui/material/Typography';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import BugReportIcon from '@mui/icons-material/BugReport';
import { useTranslation } from '../i18n/useTranslation.js';

export interface DebugEntry {
  time: string;
  msg: string;
}

/** Hook fuer ein kleines, anhaengendes Debug-Log (Laufzeit-Schritte fuer den Entwickler). */
export function useDebugLog() {
  const { locale } = useTranslation();
  const [entries, setEntries] = useState<DebugEntry[]>([]);
  const add = useCallback(
    (msg: string) => {
      setEntries((prev) => [...prev, { time: new Date().toLocaleTimeString(locale), msg }]);
    },
    [locale],
  );
  const clear = useCallback(() => setEntries([]), []);
  return { entries, add, clear };
}

/** Debug-Panel oben rechts im Fenster - listet Lade-/Verbindungs-Schritte zeilenweise auf. */
export function DebugLog({
  entries,
  accentColor,
}: {
  entries: DebugEntry[];
  /** Optionaler Session-Farb-Akzent (linke Border), z.B. fuer die Verbindungs-Statusleiste. */
  accentColor?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (boxRef.current) {
      boxRef.current.scrollTop = boxRef.current.scrollHeight;
    }
  }, [entries]);

  if (!open) {
    return (
      <Box sx={{ position: 'fixed', top: 8, right: 8, zIndex: 1000 }}>
        <Tooltip title={t('debug.open')}>
          <IconButton size="small" onClick={() => setOpen(true)}>
            <BugReportIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        position: 'fixed',
        top: 8,
        right: 8,
        zIndex: 1000,
        width: 400,
        maxWidth: '60vw',
        maxHeight: 240,
        overflow: 'auto',
        bgcolor: 'rgba(0,0,0,0.78)',
        color: '#9fe6a0',
        fontFamily: 'monospace',
        fontSize: 11,
        lineHeight: 1.4,
        borderRadius: 1,
        p: 1,
        boxShadow: 2,
        borderLeft: accentColor ? `3px solid ${accentColor}` : undefined,
      }}
      ref={boxRef}
    >
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.5, color: '#ddd' }}>
        <Typography component="span" variant="inherit">
          {t('debug.title')}
        </Typography>
        <IconButton size="small" color="inherit" title={t('debug.close')} onClick={() => setOpen(false)} sx={{ p: 0 }}>
          ✕
        </IconButton>
      </Box>
      {entries.map((entry, i) => (
        <Box key={i}>
          <Typography component="span" variant="inherit" sx={{ color: '#7aa' }}>
            {entry.time}
          </Typography>{' '}
          {entry.msg}
        </Box>
      ))}
      {entries.length === 0 && <Box sx={{ color: '#777' }}>{t('debug.empty')}</Box>}
    </Box>
  );
}
