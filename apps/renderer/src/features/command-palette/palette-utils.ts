/**
 * Reine Logik der Command Palette (separat testbar, ohne React-Harness):
 * Suchfeld-Filter + Sektion-Reihenfolge.
 */

import type { ReactNode } from 'react';
import type { VaultEntrySummary } from '@ssh-central/ipc-contracts';

export type PaletteSection = 'actions' | 'hosts' | 'vault';

export interface PaletteItem {
  id: string;
  section: PaletteSection;
  label: string;
  hint?: string;
  icon?: ReactNode;
  action: () => void;
}

export const PALETTE_SECTION_ORDER: PaletteSection[] = ['actions', 'hosts', 'vault'];

/** Filtert die Palette-Items nach Query (Label + Hint, case-insensitiv). */
export function filterPaletteItems<T extends PaletteItem>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return items;
  }
  return items.filter((item) => `${item.label} ${item.hint ?? ''}`.toLowerCase().includes(q));
}

/** Liefert die Sektionen in Anzeige-Reihenfolge, die mindestens einen Treffer haben. */
export function orderedPaletteSections<T extends PaletteItem>(items: T[]): PaletteSection[] {
  return PALETTE_SECTION_ORDER.filter((section) => items.some((item) => item.section === section));
}

export interface VaultPaletteLabels {
  untitled: string;
  key: string;
  copyPassword: string;
  copyPublicKey: string;
}

export interface VaultPaletteActions {
  copyPassword: (entry: VaultEntrySummary) => void;
  copyPublicKey: (entry: VaultEntrySummary) => void;
}

/**
 * Baut die Tresor-Palette-Eintraege: Passwort-Eintraege kopieren das Passwort (mit
 * Bestaetigung), Key-Eintraege bieten "Oeffentlichen Key kopieren" ohne Bestaetigung an.
 */
export function buildVaultPaletteItems(
  entries: VaultEntrySummary[],
  labels: VaultPaletteLabels,
  actions: VaultPaletteActions,
): PaletteItem[] {
  return entries.map((entry): PaletteItem => {
    const title = entry.title || labels.untitled;
    if (entry.hasKeyData) {
      const keyInfo = entry.fingerprint || entry.keyType || labels.key;
      return {
        id: `vault:publicKey:${entry.id}`,
        section: 'vault',
        label: title,
        hint: `${keyInfo} · ${labels.copyPublicKey}`,
        action: () => actions.copyPublicKey(entry),
      };
    }
    return {
      id: `vault:copy:${entry.id}`,
      section: 'vault',
      label: title,
      hint: `${entry.userName ?? ''} · ${labels.copyPassword}`,
      action: () => actions.copyPassword(entry),
    };
  });
}
