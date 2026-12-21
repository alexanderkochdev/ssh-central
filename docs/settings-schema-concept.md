# Konzept: SettingDefinition (deklaratives Settings-Schema mit generischer UI)

> **Wiederverwendbar** — Dieses Dokument beschreibt das Muster unabhängig von SSH Central und
> ist bewusst framework-agnostisch gehalten. Die Beispiele nutzen TypeScript-Notation; das Muster
> selbst ist auf jede Sprache und jedes UI-Framework übertragbar.
> Als Vorlage für neue Projekte oder als Konventions-/Systembeschreibung kopierbar.

## Kernprinzip

Settings werden als **Daten** beschrieben, nicht als UI-Code. Eine Definition liefert
gleichzeitig UI-Schema, Validierung und Default. Code verzweigt **nur** über `type` —
niemals über `key`.

```
Definition (Daten)  ->  Renderer (generischer Code)  ->  UI
                                    |
                                    +->  Persistenz/Validierung (gleiche Daten)
```

## 1. Definition

```ts
interface SettingDefinition {
  key: string;        // stabiler Identifier = Feldname im Values-Objekt
  type: SettingType;  // Diskriminator -> wählt das Control
  label: string;      // i18n-KEY, nicht der Text
  description?: string; // i18n-KEY, erscheint im Info-Hover
  default: SettingValue;
  options?: { value: string; label: string }[]; // Auswahl-Typen
  min?: number; max?: number; step?: number;    // number
  maxLength?: number;                            // string
  validate?: (value: SettingValue) => string | null; // Fehler-i18n-Key oder null
}

type SettingValue = string | number | boolean | string[];
type SettingType =
  | 'boolean' | 'select' | 'multiSelect' | 'string' | 'number'
  | 'folder' | 'file' | 'secret' | 'custom';
```

Regeln:

- `label`, `description` und `option.label` sind **immer i18n-Keys**, nie Klartext.
- `validate` gibt einen **Key** zurück, nie formatierten Text.
- Pro Setting existiert genau **eine** Definition als Single Source of Truth.

## 2. UI-Contract (Einheits-Layout, für JEDE Setting identisch)

```
[ Label (i18n)  (i) ]                    [ Control ]
                     +- Hover/Focus -> description
```

- Label links (Text), Info-Button daneben, Control rechts.
- Info-Button **nur** rendern, wenn `description` existiert.
- Info-Button: `aria-label` = Label, Tooltip bei Hover **und** Focus.
- Beschreibung im Hover statt inline -> kompakte Zeilen.
- Der Contract lebt in **einer** Feldkomponente, nicht als Copy-Paste.

## 3. Komponenten-Architektur

```
SettingsRenderer   -> iteriert den Section-Baum
 + SectionComponent -> Titel + Ein-/Ausklappen (Standard: zu) + Rekursion
    + SettingField  -> Label + Info-Button + Control  <-- Contract lebt HIER
       + Control    -> per switch/registry über type
```

Sections:

```ts
interface SettingSection {
  id: string;
  title: string;                 // i18n-Key
  description?: string;
  sections?: SettingSection[];   // Unterabschnitte (rekursiv)
  settings: SettingDefinition[]; // Referenzen, keine Kopien
}
```

Der Baum enthält die Definitions per Referenz/Filter, er dupliziert sie nicht — sonst
gibt es zwei Wahrheiten pro Setting.

## 4. Datenfluss (unidirektional, Persistenz = Wahrheit)

1. Store **optimistisch** aktualisieren (UI reagiert sofort).
2. Persistenz: sanitisieren + validieren + clammen.
3. Kanonischen Stand **zurückpushen**.
4. UI spiegelt den gültigen Wert.

```ts
setValue: (key, value) => {
  set((s) => ({ ...s, [key]: value }));        // 1. optimistisch
  persist({ [key]: value }).then((valid) => {  // 2. + 3.
    set(valid);                                // 4. kanonisch
  });
};
```

Warum so: Die UI fühlt sich sofort an, und die Regel ist genau **einmal** implementiert
(nicht doppelt in UI und Backend). Setzt der Nutzer einen Wert außerhalb der Grenzen,
springt die Anzeige sichtbar auf den geklemmten Wert — der Nutzer *sieht* die Regel.

## 5. Sanitizer (einmal, für ALLE Speicher)

```ts
function sanitize(definitions, base, patch) {
  const result = { ...base };
  for (const def of definitions) {
    if (!(def.key in patch)) continue;
    const value = patch[def.key];

    if (def.type === 'number') {
      const n = typeof value === 'number' ? value : Number(value);
      if (Number.isFinite(n))
        result[def.key] = Math.min(def.max ?? Infinity, Math.max(def.min ?? -Infinity, n));
      continue;                          // nicht-finite -> alten Wert behalten
    }
    if (def.validate?.(value)) continue; // ungültig -> alten Wert behalten
    result[def.key] = value;
  }
  return result;
}
```

Eigenschaften:

- Unbekannte Keys bleiben erhalten (`{ ...base }`), z.B. komplexe Maps/Listen außerhalb des Schemas.
- Ungültige Werte fallen **still** auf den alten Wert zurück, statt zu crashen. Nur mit
  `fallbackToDefault: true` markierte Settings (z.B. `updateChannel`) fallen stattdessen auf
  ihren Schema-Default zurück.
- Strings werden zu Zahlen koerziert (fängt Altdaten und Form-Inputs ab).
- Identische Logik in jedem Speicher — kein "hier clamps es, dort nicht".

## 6. Type-Mapping

| type        | Control                  | Werttyp  | Besonderheit                         |
| ----------- | ------------------------ | -------- | ------------------------------------ |
| boolean     | Switch                   | boolean  | direkt `checked`                     |
| select      | Dropdown                 | string   | Optionen über `options`              |
| multiSelect | Mehrfachauswahl          | string[] | Reihenfolge normalisieren            |
| string      | Textfeld                 | string   | maxLength                            |
| number      | Zahlfeld                 | number   | min/max/step, Commit bei Blur/Enter  |
| folder      | Button -> nativer Picker | string   | Pfad mit Ellipsis                    |
| file        | Button -> nativer Picker | string   | Pfad mit Ellipsis                    |
| secret      | maskiertes Feld          | string   | nie loggen, nie Klartext exportieren |
| custom      | per Registry             | beliebig | Erweiterungspunkt                    |

### Klassiker: das "festgenagelte" Number-Feld

Ein naiv kontrolliertes Number-Input (`Number(value) || 0`) kämpft beim Tippen:
Zwischenzustände (leeres Feld, `"1."`) sind unmöglich. Lösung: lokaler String-State,
Commit bei Blur/Enter, Sync bei externem (geklemmtem) Wert.

```tsx
function NumberField({ value, min, max, step, onChange }) {
  const [text, setText] = useState(String(value));

  useEffect(() => { setText(String(value)); }, [value]);   // externer Wert

  function commit() {
    const n = Number(text);
    if (!Number.isFinite(n)) { setText(String(value)); return; }
    onChange(n);
  }

  return <input type="number" value={text} min={min} max={max} step={step}
                onChange={(e) => setText(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => e.key === 'Enter' && commit()} />;
}
```

## 7. Pflicht-Konventionen

- `type` ist die **einzige** Verzweigung im Renderer.
- Validierung **nie nur im UI** (umgehbar) und **nie nur im Backend** (Nutzer sieht keine Regel).
- Erweiterbarkeit einplanen: Registry für eigene Controls, `visible(values)` / `disabled(values)`
  als Funktionen statt Fixlisten, Scope/Namespace im `key` bei mehreren Speichern.
- `key`-Umbenennungen brauchen eine Alt->Neu-Migration.

## 8. Anti-Patterns

- `key`-basierte Sonderfälle im Renderer (statt `type`).
- Klartext statt i18n-Key in Label/Beschreibung.
- Zwei Speicher mit unterschiedlicher Validierungslogik.
- Fixe Sichtbarkeitslisten statt Funktionen.
- Eigene Feld-Layouts pro Setting (Contract brechen).

## 9. Checkliste

**Neue Setting:** Feld im Values-Typ -> Default -> Definition -> Section -> i18n-Keys (alle Sprachen).

**Neuer Type:** in `SettingType` aufnehmen -> Control in Registry/switch -> Default + Sanitizer
berücksichtigen -> Test: jeder Type rendert, jeder Default ist gültig.

## 10. Wann NICHT verwenden

Unter ca. 15-20 Settings oder bei überwiegend Sonder-Widgets lohnt sich der generische Renderer
nicht — dann die Felder direkt bauen.

## Referenz im Projekt

Die konkrete Umsetzung in SSH Central (dieses Muster, angewendet):

- Schema: `packages/ipc-contracts/src/setting-definitions.ts`
- UI: `apps/renderer/src/components/settings/` (`SettingsRenderer`, `SettingSectionComponent`, `SettingComponent`)
- Dialoge: `apps/renderer/src/features/settings/`
- Sanitizer/Vertrag im Main: `apps/desktop/src/main/services/settings-provider.ts`
- Reaktiver Mirror: `apps/renderer/src/store/settings-store.ts`
- Bereich "Updates" der Benutzer-Einstellungen:
  `apps/renderer/src/components/settings/UpdatesSection.tsx` (installierte Version + Update-Kanal),
  reine Kanal-Logik in `app-settings.ts`.

### Anwendungsfall: `updateChannel` (Update-Kanal Stable/Develop)

- Setting `updateChannel: 'stable' | 'dev'` in `UserSettings` (geräteweit), nicht in
  `VaultSettings`. Schema-Default ist `'stable'`; ohne gespeicherten Wert leitet der Main-Process
  den effektiven Kanal aus `app.getVersion()` ab (Dev-Build mit `-dev.<n>` -> `'dev'`, sonst
  `'stable'`) und persistiert diesen Standard nicht.
- Definition: `type: 'select'` mit den Optionen `stable`/`dev`; `validate` akzeptiert nur diese
  beiden Werte. Über `fallbackToDefault: true` fällt der Sanitizer bei ungültigen Werten auf den
  Schema-Default (`'stable'`) zurück; fehlende Werte behalten den bisherigen Stand (alle übrigen
  Settings behalten bei ungültigen Werten generell den bisherigen Wert).
- Wirkung im Main-Process: `updateChannel` steuert `channel`/`allowPrerelease` von
  electron-updater (`'dev'` -> Kanal `dev`, Pre-Releases erlaubt; `'stable'` -> Kanal `latest`,
  Pre-Releases ignoriert; `allowDowngrade` bleibt immer `false`) sowie den GitHub-Release-Check.
  Ein Kanalwechsel wird augenblicklich angewandt und löst einmalig `update:checkNow` aus.
- Details zum Update-Fluss: [`releases.md`](releases.md).
