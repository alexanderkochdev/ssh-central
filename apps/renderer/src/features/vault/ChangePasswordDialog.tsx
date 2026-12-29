import { useState, type FormEvent } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import Alert from '@mui/material/Alert';
import { useVaultStore } from '../../store/vault-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';

interface ChangePasswordDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Aendert das Master-Passwort des Tresors (verifiziert das aktuelle im Main-Process). */
export function ChangePasswordDialog({ open, onClose }: ChangePasswordDialogProps) {
  const { t } = useTranslation();
  const changeMasterPassword = useVaultStore((s) => s.changeMasterPassword);
  const loading = useVaultStore((s) => s.loading);
  const error = useVaultStore((s) => s.error);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (loading || next !== confirm) {
      return;
    }
    const ok = await changeMasterPassword(current, next);
    if (ok) {
      setCurrent('');
      setNext('');
      setConfirm('');
      onClose();
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>{t('vault.changePasswordTitle')}</DialogTitle>
      <Box component="form" onSubmit={submit}>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label={t('vault.currentPassword')}
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            fullWidth
            required
            autoFocus
          />
          <TextField
            label={t('vault.nextPassword')}
            type="password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            fullWidth
            required
          />
          <TextField
            label={t('vault.confirmNextPassword')}
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            error={confirm.length > 0 && confirm !== next}
            helperText={confirm.length > 0 && confirm !== next ? t('vault.passwordMismatch') : ' '}
            fullWidth
            required
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button type="submit" variant="contained" disabled={loading}>
            {t('vault.changePasswordSubmit')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
