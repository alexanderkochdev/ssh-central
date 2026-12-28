/** Bringt `items` in die gespeicherte Reihenfolge. Eintraege ohne Position folgen am Ende (reine Funktion). */
export function applyOrder<T extends { id: string }>(items: T[], order: string[]): T[] {
  if (order.length === 0) {
    return items;
  }
  const positions = new Map(order.map((id, position) => [id, position]));
  const positionOf = (item: T) => positions.get(item.id) ?? order.length;
  return [...items].sort((a, b) => positionOf(a) - positionOf(b));
}

/**
 * Verschiebt `id` in die Luecke `slot` (0 = vor dem ersten, `ids.length` = hinter dem letzten Eintrag).
 * Liefert `null`, wenn sich dadurch nichts aendert (reine Funktion).
 */
export function moveToSlot(ids: string[], id: string, slot: number): string[] | null {
  const from = ids.indexOf(id);
  if (from === -1 || slot < 0 || slot > ids.length || slot === from || slot === from + 1) {
    return null;
  }
  const rest = ids.filter((other) => other !== id);
  rest.splice(slot > from ? slot - 1 : slot, 0, id);
  return rest;
}
