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

/** Sichtbarer Text: mindestens zwei Buchstaben am Stueck; Pfade und Links (Beispielwerte) sind ausgenommen. */
const visibleText = '/^(?!\\u002F|https?:).*[A-Za-zÄÖÜäöüß]{2}/s';
/** Attribute, die der Nutzer sieht oder vorgelesen bekommt. */
const visibleAttributes =
  '/^(title|label|placeholder|helperText|aria-label|aria-description|alt|primary|secondary|description|message|body)$/';
const jsxChild = ':matches(JSXElement, JSXFragment) > JSXExpressionContainer';
const jsxAttribute = `JSXAttribute[name.name=${visibleAttributes}]`;
const notificationText = `CallExpression[callee.name="pushNotification"] > ObjectExpression > Property[key.name=/^(title|message)$/]`;

/** Jeder sichtbare Text kommt aus den Woerterbuechern. Argumente von t() trifft keiner der Selektoren. */
const hardcodedText = {
  selector: [
    `JSXText[value=${visibleText}]`,
    `${jsxAttribute} > Literal[value=${visibleText}]`,
    ...[jsxChild, `${jsxAttribute} > JSXExpressionContainer`, notificationText].flatMap((container) => [
      `${container} > Literal[value=${visibleText}]`,
      `${container} > :matches(ConditionalExpression, LogicalExpression) > Literal[value=${visibleText}]`,
      `${container} > TemplateLiteral > TemplateElement[value.raw=${visibleText}]`,
    ]),
    `CallExpression[callee.name="setError"] > Literal[value=${visibleText}]`,
  ].join(', '),
  message: 'Kein fester Text: Schluessel in i18n/de und i18n/en anlegen und t() verwenden.',
};

/** Fehler immer ueber errorText(): sonst sieht der Nutzer Electron-Vorspann und deutsche Meldungen. */
const rawErrorText = {
  selector: 'MemberExpression[property.name="message"] > TSAsExpression[typeAnnotation.typeName.name="Error"]',
  message: 'Fehler nicht direkt anzeigen: errorText(error, t) aus i18n/error-text verwenden.',
};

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
    rules: { 'no-restricted-syntax': ['error', rawHtml, hardcodedText, rawErrorText] },
  },
  {
    files: ['apps/renderer/src/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', hardcodedText, rawErrorText] },
  },
  prettier,
);
