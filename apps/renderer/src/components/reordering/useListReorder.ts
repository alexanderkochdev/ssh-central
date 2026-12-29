import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ListOrderKind } from '@ssh-central/ipc-contracts';
import { useTranslation } from '../../i18n/useTranslation.js';
import { useAppDispatch } from '../../store/index.js';
import { pushNotification } from '../../store/notificationsSlice.js';
import { useSettingsStore } from '../../store/settings-store.js';
import { applyOrder, moveToSlot } from './list-order.js';
import { errorText } from '../../i18n/error-text.js';

export interface ListReorder<T> {
  /** Alle Eintraege in eigener Reihenfolge. */
  items: T[];
  /** Nur in der vollstaendigen, unsortierten Liste ist das Ziel eindeutig. */
  isEnabled: boolean;
  /** Gerade gezogener Eintrag. */
  draggedId: string | null;
  /** Luecke, in die der Eintrag beim Loslassen faellt (0 = vor dem ersten Eintrag). */
  dropSlot: number | null;
  /** Per Tastatur verschobener Eintrag, dessen Griff nach dem Rendern wieder den Fokus bekommt. */
  focusIdRef: RefObject<string | null>;
  startDrag: (id: string) => void;
  hoverSlot: (slot: number) => void;
  endDrag: () => void;
  move: (id: string, slot: number) => void;
}

/** Eigene Reihenfolge einer Liste: anwenden, per Drag & Drop oder Tastatur aendern, im Tresor speichern. */
export function useListReorder<T extends { id: string }>(
  kind: ListOrderKind,
  unordered: T[],
  isEnabled: boolean,
): ListReorder<T> {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const order = useSettingsStore((s) => s.pendingListOrder[kind] ?? s.vault.listOrder[kind]);
  const saveListOrder = useSettingsStore((s) => s.saveListOrder);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const focusIdRef = useRef<string | null>(null);
  const items = useMemo(() => applyOrder(unordered, order), [unordered, order]);

  // Scrollt die gezogene Zeile aus der virtualisierten Liste, entfaellt ihr `dragend`. Waehrend eines Drags gibt es
  // keine Pointer-Events: eine Bewegung ohne gedrueckte Taste heisst also, dass er beendet ist.
  useEffect(() => {
    if (!draggedId) {
      return;
    }
    const handlePointerMove = (event: PointerEvent) => {
      if (event.buttons === 0) {
        endDrag();
      }
    };
    window.addEventListener('pointermove', handlePointerMove);
    return () => window.removeEventListener('pointermove', handlePointerMove);
  }, [draggedId]);

  function endDrag() {
    setDraggedId(null);
    setDropSlot(null);
  }

  function move(id: string, slot: number) {
    const ids = moveToSlot(
      items.map((item) => item.id),
      id,
      slot,
    );
    if (!ids) {
      focusIdRef.current = null;
      return;
    }
    saveListOrder(kind, ids).catch((error: Error) =>
      dispatch(pushNotification({ type: 'error', title: t('reorder.saveFailed'), message: errorText(error, t) })),
    );
  }

  return {
    items,
    isEnabled,
    draggedId,
    dropSlot,
    focusIdRef,
    startDrag: setDraggedId,
    hoverSlot: setDropSlot,
    endDrag,
    move,
  };
}
