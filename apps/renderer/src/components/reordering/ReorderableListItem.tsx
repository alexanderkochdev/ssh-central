import { useEffect, useRef, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import ListItem from '@mui/material/ListItem';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import { useTranslation } from '../../i18n/useTranslation.js';
import type { ListReorder } from './useListReorder.js';

interface ReorderableListItemProps {
  id: string;
  /** Anzeigename fuer Screenreader. */
  name: string;
  /** Position in der angezeigten Liste. */
  index: number;
  reorder: ListReorder<unknown>;
  secondaryAction: ReactNode;
  children: ReactNode;
}

/** Listenzeile mit Griff links. Nur der Griff startet das Ziehen, die Zeile selbst bleibt normal klickbar. */
export function ReorderableListItem({ id, name, index, reorder, secondaryAction, children }: ReorderableListItemProps) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLLIElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const { isEnabled, draggedId, dropSlot, focusIdRef } = reorder;
  const hint = t(isEnabled ? 'reorder.handle' : 'reorder.unavailable');

  // Die virtualisierte Liste verwendet Zeilen nach Position wieder: der Fokus muss dem Eintrag folgen.
  useEffect(() => {
    if (focusIdRef.current === id) {
      focusIdRef.current = null;
      handleRef.current?.focus();
    }
  }, [id, index, focusIdRef]);

  function slotAt(event: DragEvent<HTMLLIElement>): number {
    const { top, height } = event.currentTarget.getBoundingClientRect();
    return event.clientY < top + height / 2 ? index : index + 1;
  }

  function handleDragStart(event: DragEvent) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', '');
    if (rowRef.current) {
      event.dataTransfer.setDragImage(rowRef.current, 16, 16);
    }
    reorder.startDrag(id);
  }

  function handleDragOver(event: DragEvent<HTMLLIElement>) {
    if (!draggedId) {
      return;
    }
    // `dragenter` UND `dragover` muessen das Standardverhalten abbrechen, sonst gibt es kein `drop`.
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    reorder.hoverSlot(slotAt(event));
  }

  function handleDrop(event: DragEvent<HTMLLIElement>) {
    if (!draggedId) {
      return;
    }
    event.preventDefault();
    reorder.endDrag();
    reorder.move(draggedId, slotAt(event));
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
      return;
    }
    event.preventDefault();
    focusIdRef.current = id;
    reorder.move(id, event.key === 'ArrowUp' ? index - 1 : index + 2);
  }

  const isDropBefore = dropSlot === index;
  // Sonst zeichnet die folgende Zeile die Linie.
  const isDropAfter = dropSlot === index + 1 && index === reorder.items.length - 1;

  return (
    <ListItem
      ref={rowRef}
      disablePadding
      secondaryAction={secondaryAction}
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      sx={{
        // Abstand gehoert zur Zeile, damit zwischen zwei Zeilen keine tote Ablagezone liegt.
        py: 1,
        opacity: draggedId === id ? 0.5 : 1,
        boxShadow: (theme) =>
          isDropBefore
            ? `inset 0 2px ${theme.palette.primary.main}`
            : isDropAfter
              ? `inset 0 -2px ${theme.palette.primary.main}`
              : 'none',
      }}
    >
      {/* Der Hinweis haengt am Rahmen, weil ein gesperrter Button keinen Tooltip zeigt. */}
      <Box component="span" title={hint} sx={{ flexShrink: 0, pl: 0.5 }}>
        <IconButton
          ref={handleRef}
          size="small"
          aria-label={`${name}: ${hint}`}
          disabled={!isEnabled}
          disableRipple
          draggable={isEnabled}
          onDragStart={handleDragStart}
          onDragEnd={reorder.endDrag}
          onKeyDown={handleKeyDown}
          sx={{ cursor: 'grab' }}
        >
          <DragIndicatorIcon fontSize="small" />
        </IconButton>
      </Box>
      {children}
    </ListItem>
  );
}
