import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import TextField from '@mui/material/TextField';
import { useTranslation } from '../../i18n/useTranslation.js';

interface PassphraseEditorProps {
  newPassphrase: string;
  hasPassphrase: boolean;
  isPassphraseRemoved: boolean;
  onPassphraseChange: (value: string) => void;
  onRemoveChange: (isRemoved: boolean) => void;
}

/** Passphrase setzen/aendern oder (per Schalter) entfernen. */
export function PassphraseEditor({
  newPassphrase,
  hasPassphrase,
  isPassphraseRemoved,
  onPassphraseChange,
  onRemoveChange,
}: PassphraseEditorProps) {
  const { t } = useTranslation();
  return (
    <>
      <TextField
        label={t('vault.newPassphraseKeep')}
        value={newPassphrase}
        onChange={(e) => onPassphraseChange(e.target.value)}
        type="password"
        fullWidth
        disabled={isPassphraseRemoved}
      />
      {hasPassphrase && (
        <FormControlLabel
          control={
            <Checkbox
              checked={isPassphraseRemoved}
              onChange={(e) => {
                onRemoveChange(e.target.checked);
                if (e.target.checked) {
                  onPassphraseChange('');
                }
              }}
            />
          }
          label={t('vault.passphraseRemove')}
        />
      )}
    </>
  );
}
