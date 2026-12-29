import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

/** UI nur aus MUI: kleingeschriebene JSX-Tags sind rohes HTML. */
const rawHtml = {
  selector: 'JSXOpeningElement > JSXIdentifier[name=/^[a-z]/]',
  message: 'Kein rohes HTML: MUI-Komponente verwenden, z.B. <Box component="form"> oder <Typography component="span">.',
};

/** Altbestand mit rohem HTML (nur Warnung). Wird mit Issue #63 abgebaut: Dateien nur entfernen, nie ergaenzen. */
const rawHtmlLegacyFiles = [
  'apps/renderer/src/components/DebugLog.tsx',
  'apps/renderer/src/components/SystemBar.tsx',
  'apps/renderer/src/features/hosts/HostFormDialog.tsx',
  'apps/renderer/src/features/hosts/SftpBookmarksEditor.tsx',
  'apps/renderer/src/features/plugins/PluginPanel.tsx',
  'apps/renderer/src/features/sftp/SftpStartDirectoryDialog.tsx',
  'apps/renderer/src/features/sftp/TextPromptDialog.tsx',
  'apps/renderer/src/features/terminal/SessionBar.tsx',
  'apps/renderer/src/features/terminal/TerminalSession.tsx',
  'apps/renderer/src/features/vault/ChangePasswordDialog.tsx',
  'apps/renderer/src/features/vault/KeyEditDialog.tsx',
  'apps/renderer/src/features/vault/PasswordEntryDialog.tsx',
  'apps/renderer/src/features/vault/PrivateKeyEditor.tsx',
  'apps/renderer/src/features/vault/VaultGate.tsx',
];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/release/**',
      '**/build/**',
      '**/.turbo/**',
      '**/coverage/**',
    ],
  },
  {
    languageOptions: {
      // Main/Preload/Scripts (Node) + Renderer (Browser) - Node- und Browser-Globals
      // global bereitstellen, damit `no-undef` keine Fehlmeldungen erzeugt.
      globals: { ...globals.node, ...globals.browser },
    },
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // tsc (noUnusedLocals/noUnusedParameters) faengt diese bereits ab - hier deaktivieren,
      // um Doppel-Warnungen zu vermeiden.
      '@typescript-eslint/no-unused-vars': 'off',
      // Dialoge setzen beim Oeffnen absichtlich ihren State zurueck (z.B. Bearbeiten-Dialoge).
      // Die neue sehr strenge Regel wuerde diesen legitimen Fall als Fehler markieren.
      'react-hooks/set-state-in-effect': 'off',
    },
  },
  {
    files: ['apps/renderer/src/**/*.tsx', 'packages/ui/src/**/*.tsx'],
    rules: { 'no-restricted-syntax': ['error', rawHtml] },
  },
  {
    files: rawHtmlLegacyFiles,
    rules: { 'no-restricted-syntax': ['warn', rawHtml] },
  },
  prettier,
);
