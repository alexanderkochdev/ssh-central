import { useEffect, useState, type FormEvent } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import type { VaultEntrySummary } from '@ssh-central/ipc-contracts';
import { useTranslation } from '../../i18n/useTranslation.js';
import { buildKeyUpdateRequest } from './key-edit.js';
import { KeyPublicInfo } from './KeyPublicInfo.js';
import { PassphraseEditor } from './PassphraseEditor.js';
import { PrivateKeyEditor } from './PrivateKeyEditor.js';

interface KeyEditDialogProps {
  open: boolean;
  entry: VaultEntrySummary | null;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Bearbeitet einen SSH-Key-Eintrag: Name, Kommentar/Notizen, Passphrase setzen/entfernen
 * und den privaten Key per Einfuegen oder Datei-Import ersetzen. Der private Key selbst
 * wird nie angezeigt.
 */
export function KeyEditDialog({ open, entry, onClose, onSaved }: KeyEditDialogProps) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [newPassphrase, setNewPassphrase] = useState('');
  const [isPassphraseRemoved, setIsPassphraseRemoved] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle(entry?.title ?? '');
      setNotes(entry?.notes ?? '');
      setPrivateKey('');
      setNewPassphrase('');
      setIsPassphraseRemoved(false);
      setIsSaving(false);
      setError(null);
    }
  }, [open, entry]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!entry) {
      return;
    }
    setError(null);
    setIsSaving(true);
    try {
      const input = { title, notes, privateKey, newPassphrase, isPassphraseRemoved };
      await window.api.vault.keys.update(buildKeyUpdateRequest(entry, input));
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{t('vault.keyEditTitle')}</DialogTitle>
      <form onSubmit={submit}>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label={t('vault.entryTitle')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            fullWidth
            autoFocus
          />
          <TextField
            label={t('vault.keyNotes')}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            multiline
            minRows={2}
            fullWidth
          />
          <KeyPublicInfo publicKey={entry?.publicKey} fingerprint={entry?.fingerprint} />
          <PrivateKeyEditor value={privateKey} isDisabled={isSaving} onChange={setPrivateKey} onError={setError} />
          <PassphraseEditor
            newPassphrase={newPassphrase}
            hasPassphrase={Boolean(entry?.hasPassphrase)}
            isPassphraseRemoved={isPassphraseRemoved}
            onPassphraseChange={setNewPassphrase}
            onRemoveChange={setIsPassphraseRemoved}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button type="submit" variant="contained" disabled={isSaving}>
            {t('action.save')}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
