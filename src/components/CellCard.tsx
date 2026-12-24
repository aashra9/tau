import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardCopy,
  Columns2,
  CopyPlus,
  FileDown,
  GripVertical,
  Loader2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Play,
  Plus,
  Rows2,
  Settings2,
  Square,
  Terminal,
  Trash2,
  WrapText,
} from 'lucide-react';
import {
  memo,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { parseAnsi } from '../lib/ansi';
import { CELL_KINDS, CELL_LABELS, cellEditorLabel } from '../lib/document';
import { cellToMarkdown } from '../lib/exportMarkdown';
import { diagnosticOffset, parseLeanDiagnostics } from '../lib/lean';
import { loadPreference, savePreference } from '../lib/preferences';
import { isRunnableCell, type RunMark, runMarkLabel } from '../lib/runState';
import { runtimeFor } from '../lib/runtimes';
import { STORAGE_KEYS } from '../lib/storageKeys';
import type { Cell, CellKind, CellLayout } from '../types';
import { CellDisplays } from './CellDisplays';
import { CellIcon } from './CellIcon';
import { CodeEditor, type EditorHandle } from './CodeEditor';
import { LatexPreview, MarkdownPreview } from './Previews';
import type { SettingsTab } from './SettingsModal';

const OUTPUT_PREVIEW_LINES = 24;

type DropPosition = 'before' | 'after';

interface CellCardProps {
  cell: Cell;
  index: number;
  total: number;
  busy: boolean;
  runMark: RunMark;
  stale?: boolean;
  dragging: boolean;
  active: boolean;
  readingMode: boolean;
  /** Untrusted notebooks must not execute saved rich HTML output. */
  trusted: boolean;
  /** The block is in an editing session (toggle visible, header pinned). */
  editing: boolean;
  onEditingChange: (id: string, editing: boolean) => void;
  onViewChange: (id: string, view: 'input' | 'output') => void;
  collapsed: boolean;
  canRunFromHere: boolean;
  canRunAbove: boolean;
  onSourceChange: (id: string, source: string) => void;
  onRun: (cell: Cell) => void;
  onCancel: (cell: Cell) => void;
  onCompile: (cell: Cell) => void;
  onRunFromHere: (id: string) => void;
  onRunAbove: (id: string) => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onToggleCollapsed: (id: string) => void;
  onDelete: (id: string) => void;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onDropOn: (id: string, position: DropPosition) => void;
  onMoveBy: (id: string, direction: -1 | 1) => void;
  onMoveTo: (sourceId: string, targetId: string, position: DropPosition) => void;
  onInsertAt: (id: string, where: 'above' | 'below', kind?: CellKind) => void;
  onChangeLayout: (id: string, layout: CellLayout) => void;
  onDuplicate: (id: string) => void;
  onChangeKind: (id: string, kind: CellKind) => void;
  onClearOutput: (id: string) => void;
  onCopyText: (text: string, successMessage?: string) => void;
  onFocusCell: (id: string) => void;
  registerEditor: (id: string, node: EditorHandle | null) => void;
  registerCard: (id: string, node: HTMLElement | null) => void;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

/** Remove hold-to-drag indicators left on any card by a previous gesture. */
function clearHoldIndicators(): void {
  document
    .querySelectorAll('.cell-card.hold-drop-before, .cell-card.hold-drop-after')
    .forEach((element) => {
      element.classList.remove('hold-drop-before', 'hold-drop-after');
    });
}

function CellCardComponent({
  cell,
  index,
  total,
  busy,
  runMark,
  stale,
  dragging,
  active,
  readingMode,
  trusted,
  editing,
  onEditingChange,
  onViewChange,
  collapsed,
  canRunFromHere,
  canRunAbove,
  onSourceChange,
  onRun,
  onCancel,
  onCompile,
  onRunFromHere,
  onRunAbove,
  onOpenSettings,
  onToggleCollapsed,
  onDelete,
  onDragStart,
  onDragEnd,
  onDropOn,
  onMoveBy,
  onMoveTo,
  onInsertAt,
  onChangeLayout,
  onDuplicate,
  onChangeKind,
  onClearOutput,
  onCopyText,
  onFocusCell,
  registerEditor,
  registerCard,
}: CellCardProps) {
  const [liveElapsed, setLiveElapsed] = useState(0);
  const [headerIdle, setHeaderIdle] = useState(false);
  const idleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!busy) return;
    const started = performance.now();
    setLiveElapsed(0);
    const timer = window.setInterval(() => setLiveElapsed(performance.now() - started), 250);
    return () => window.clearInterval(timer);
  }, [busy]);
  const [expandOutput, setExpandOutput] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [kindMenuOpen, setKindMenuOpen] = useState(false);
  const [kindFilter, setKindFilter] = useState('');
  const [wrapOutput, setWrapOutput] = useState(() => loadPreference(STORAGE_KEYS.outputWrap, true));
  const [dropPosition, setDropPosition] = useState<DropPosition | null>(null);
  const [holding, setHolding] = useState(false);
  const cardRef = useRef<HTMLElement | null>(null);
  const outputPreRef = useRef<HTMLPreElement | null>(null);
  const stickToTailRef = useRef(true);
  const menuRef = useRef<HTMLDivElement>(null);
  const kindMenuRef = useRef<HTMLDivElement>(null);
  const menuElRef = useRef<HTMLDivElement>(null);
  const kindMenuElRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const [kindMenuPos, setKindMenuPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const editorRef = useRef<EditorHandle | null>(null);
  const suppressClickRef = useRef(false);
  const holdRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
    moved: boolean;
    target: { id: string; position: DropPosition } | null;
    timer: number | null;
  } | null>(null);

  const executable = isRunnableCell(cell);
  const previewable = cell.kind === 'markdown' || cell.kind === 'latex';
  const awaitingOutput =
    (executable || cell.kind === 'latex') && cell.output === undefined && !busy;
  // One pane at a time: `input` is the source editor, `output` is the result
  // (or the rendered preview for prose). The choice is persisted per block.
  const textReadable = cell.kind === 'text';
  const hasOutputPane = cell.output !== undefined || previewable;
  const view = cell.view ?? (hasOutputPane ? 'output' : 'input');
  // Allow explicit editing even in reading mode (double-click / Enter-to-edit).
  const editorVisible = (!readingMode || editing) && !collapsed && view === 'input';
  // Text cells have no preview/output pane; in reading mode render their source as prose.
  const readingText = textReadable && readingMode && !editing && !collapsed;
  const outputVisible =
    !collapsed &&
    ((readingMode && !editing) || view === 'output') &&
    (hasOutputPane || textReadable);
  const splitEligible = previewable && editorVisible && cell.layout !== 'stacked';
  const layoutIsSideBySide =
    cell.layout === 'side-by-side' ||
    (cell.layout === undefined && typeof window !== 'undefined' && window.innerWidth >= 1280);
  const lineCount = cell.source.split('\n').length;
  const placeholder =
    cell.kind === 'text'
      ? 'Write plain text here…'
      : cell.kind === 'markdown'
        ? 'Write Markdown here…'
        : 'Write your mathematics here…';

  const settingsTarget: SettingsTab =
    cell.kind === 'lean' || cell.kind === 'latex'
      ? cell.kind
      : runtimeFor(cell.kind)
        ? (cell.kind as SettingsTab)
        : 'advanced';
  const configurationError =
    cell.status === 'error' &&
    /not found|no such file|command not found|executable|mathlib|olean|enoent|spawn|path/i.test(
      cell.output ?? '',
    );
  const outputStale = runMark === 'changed' && cell.output !== undefined;
  const diagnostics = useMemo(
    () =>
      cell.kind === 'lean' && cell.output && !outputStale ? parseLeanDiagnostics(cell.output) : [],
    [cell.kind, cell.output, outputStale],
  );
  const outputLines = cell.output ? cell.output.split('\n') : [];
  const outputLineCount = outputLines.length;
  const outputTruncated = !expandOutput && outputLineCount > OUTPUT_PREVIEW_LINES;
  const visibleOutput = outputTruncated
    ? outputLines.slice(0, OUTPUT_PREVIEW_LINES).join('\n')
    : (cell.output ?? '');
  const outputSpans = visibleOutput ? parseAnsi(visibleOutput) : [];
  const outputClass = `${wrapOutput ? 'wrap' : ''}${expandOutput ? ' expanded' : ''}`.trim();

  const setCard = useCallback(
    (node: HTMLElement | null) => {
      cardRef.current = node;
      registerCard(cell.id, node);
    },
    [cell.id, registerCard],
  );

  // While a cell streams, keep the output pinned to the tail unless the user
  // scrolled up to read something.
  // biome-ignore lint/correctness/useExhaustiveDependencies: visibleOutput is the streaming trigger; the scroll target is read from the DOM.
  useEffect(() => {
    if (!busy) {
      stickToTailRef.current = true;
      return;
    }
    const pre = outputPreRef.current;
    if (pre && stickToTailRef.current) pre.scrollTop = pre.scrollHeight;
  }, [busy, visibleOutput]);

  const handleOutputScroll = (event: React.UIEvent<HTMLPreElement>) => {
    const element = event.currentTarget;
    stickToTailRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
  };

  const setEditor = useCallback(
    (node: EditorHandle | null) => {
      editorRef.current = node;
      registerEditor(cell.id, node);
    },
    [cell.id, registerEditor],
  );

  const updateKindMenuPos = useCallback(() => {
    const anchor = kindMenuRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(280, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const below = spaceBelow >= Math.min(260, spaceAbove) || spaceBelow >= spaceAbove;
    const maxHeight = Math.max(160, Math.min(420, (below ? spaceBelow : spaceAbove) - 8));
    const top = below ? rect.bottom + 6 : Math.max(8, rect.top - maxHeight - 6);
    setKindMenuPos({ top, left, width, maxHeight });
  }, []);

  useEffect(() => {
    if (!kindMenuOpen) {
      setKindMenuPos(null);
      return;
    }
    updateKindMenuPos();
    window.addEventListener('resize', updateKindMenuPos);
    window.addEventListener('scroll', updateKindMenuPos, true);
    return () => {
      window.removeEventListener('resize', updateKindMenuPos);
      window.removeEventListener('scroll', updateKindMenuPos, true);
    };
  }, [kindMenuOpen, updateKindMenuPos]);

  const updateMenuPos = useCallback(() => {
    const anchor = menuRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = 180;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const below = spaceBelow >= 220 || spaceBelow >= spaceAbove;
    const maxHeight = Math.max(160, Math.min(420, (below ? spaceBelow : spaceAbove) - 8));
    const top = below ? rect.bottom + 6 : Math.max(8, rect.top - maxHeight - 6);
    setMenuPos({ top, left, width, maxHeight });
  }, []);

  useEffect(() => {
    if (!menuOpen) {
      setMenuPos(null);
      return;
    }
    updateMenuPos();
    window.addEventListener('resize', updateMenuPos);
    window.addEventListener('scroll', updateMenuPos, true);
    return () => {
      window.removeEventListener('resize', updateMenuPos);
      window.removeEventListener('scroll', updateMenuPos, true);
    };
  }, [menuOpen, updateMenuPos]);

  useEffect(() => {
    if (!menuOpen && !kindMenuOpen) return;
    const closeMenus = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuOpen && !menuRef.current?.contains(target) && !menuElRef.current?.contains(target)) {
        setMenuOpen(false);
      }
      if (
        kindMenuOpen &&
        !kindMenuRef.current?.contains(target) &&
        !kindMenuElRef.current?.contains(target)
      ) {
        setKindMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Return focus to the trigger that opened the menu.
      if (menuOpen)
        menuRef.current?.querySelector<HTMLElement>('button[aria-haspopup="menu"]')?.focus();
      if (kindMenuOpen)
        kindMenuRef.current?.querySelector<HTMLElement>('button[aria-haspopup="menu"]')?.focus();
      setMenuOpen(false);
      setKindMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeMenus);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeMenus);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [menuOpen, kindMenuOpen]);

  // Move focus into an open menu, as the ARIA menu pattern expects.
  useEffect(() => {
    if (menuOpen && menuPos)
      menuElRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
  }, [menuOpen, menuPos]);
  useEffect(() => {
    if (!kindMenuOpen) {
      setKindFilter('');
      return;
    }
    if (!kindMenuPos) return;
    // The filter is the entry point; arrows move from it into the list.
    const filter =
      kindMenuElRef.current?.querySelector<HTMLInputElement>('.kind-menu-filter input');
    (filter ?? kindMenuElRef.current?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
  }, [kindMenuOpen, kindMenuPos]);

  useEffect(() => {
    savePreference(STORAGE_KEYS.outputWrap, wrapOutput);
  }, [wrapOutput]);

  /** Reveal the source editor and pin the header for an editing session. */
  const beginEditing = () => {
    if (collapsed) return;
    onEditingChange(cell.id, true);
    onViewChange(cell.id, 'input');
    window.requestAnimationFrame(() => editorRef.current?.focus());
  };

  /** Leave the editing session and return to the rendered pane if there is one. */
  const endEditing = () => {
    onEditingChange(cell.id, false);
    if (hasOutputPane) onViewChange(cell.id, 'output');
  };

  /** Toggle between source and the rendered/output pane (⌥↵). */
  const toggleView = () => {
    if (view === 'output') {
      beginEditing();
      return;
    }
    if (!hasOutputPane) return;
    onEditingChange(cell.id, false);
    onViewChange(cell.id, 'output');
  };

  // Clicking outside the block ends the editing session, so the toggle is not
  // left behind on a block the user moved on from.
  useEffect(() => {
    if (!editing) return;
    const onPointerDown = (event: PointerEvent) => {
      if (cardRef.current?.contains(event.target as Node)) return;
      onEditingChange(cell.id, false);
      if (cell.output !== undefined || previewable) onViewChange(cell.id, 'output');
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [cell.id, cell.output, editing, onEditingChange, onViewChange, previewable]);

  // In reading mode the header fades after a few idle seconds to reduce chrome,
  // but stays interactive and returns on pointer/keyboard activity.
  const revealHeader = useCallback(() => {
    setHeaderIdle(false);
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    if (!readingMode) return;
    idleTimerRef.current = window.setTimeout(() => setHeaderIdle(true), 3000);
  }, [readingMode]);
  useEffect(() => {
    revealHeader();
    return () => {
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    };
  }, [revealHeader]);
  useEffect(() => {
    if (!readingMode) setHeaderIdle(false);
  }, [readingMode]);

  // A finished run reveals its result, unless the user is still editing.
  const previousBusy = useRef(busy);
  useEffect(() => {
    const finished = previousBusy.current && !busy;
    previousBusy.current = busy;
    if (finished && !editing && (cell.output !== undefined || previewable)) {
      onViewChange(cell.id, 'output');
    }
  }, [busy, cell.id, cell.output, editing, onViewChange, previewable]);

  const handleToolbarClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (holdRef.current?.active) return;
    const target = event.target as HTMLElement;
    if (
      target.closest(
        'button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="menu"], .cell-menu, .cell-actions',
      )
    ) {
      return;
    }
    if (window.getSelection()?.toString()) return;
    onToggleCollapsed(cell.id);
  };

  const endHold = useCallback(
    (commit: boolean) => {
      const state = holdRef.current;
      if (!state) return;
      if (state.timer !== null) window.clearTimeout(state.timer);
      if (commit && state.active && state.target) {
        onMoveTo(cell.id, state.target.id, state.target.position);
      }
      if (state.active && state.moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 150);
      }
      holdRef.current = null;
      setHolding(false);
      clearHoldIndicators();
      document.body.classList.remove('is-holding');
    },
    [cell.id, onMoveTo],
  );

  const handleToolbarPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || holdRef.current) return;
    const target = event.target as HTMLElement;
    if (
      target.closest(
        'button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="menu"], .cell-menu, .cell-actions',
      )
    ) {
      return;
    }
    if (window.getSelection()?.toString()) return;
    const state = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      moved: false,
      target: null as { id: string; position: DropPosition } | null,
      timer: null as number | null,
    };
    state.timer = window.setTimeout(() => {
      if (holdRef.current !== state) return;
      state.active = true;
      setHolding(true);
      document.body.classList.add('is-holding');
    }, 260);
    holdRef.current = state;
  };

  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const state = holdRef.current;
      if (!state || event.pointerId !== state.pointerId) return;
      if (!state.active) {
        if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) > 8) {
          if (state.timer !== null) window.clearTimeout(state.timer);
          holdRef.current = null;
        }
        return;
      }
      event.preventDefault();
      state.moved = true;
      suppressClickRef.current = true;
      const element = document.elementFromPoint(event.clientX, event.clientY);
      const card = element?.closest<HTMLElement>('.cell-card[data-cell-id]');
      const id = card?.dataset.cellId;
      clearHoldIndicators();
      if (!card || !id || id === cell.id) {
        state.target = null;
        return;
      }
      const rect = card.getBoundingClientRect();
      const position: DropPosition =
        event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      state.target = { id, position };
      card.classList.add(position === 'before' ? 'hold-drop-before' : 'hold-drop-after');
    };
    const handleUp = (event: PointerEvent) => {
      const state = holdRef.current;
      if (!state || event.pointerId !== state.pointerId) return;
      endHold(true);
    };
    const handleCancel = () => endHold(false);
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') endHold(false);
    };
    document.addEventListener('pointermove', handleMove, { passive: false });
    document.addEventListener('pointerup', handleUp);
    document.addEventListener('pointercancel', handleCancel);
    document.addEventListener('keydown', handleEscape);
    window.addEventListener('blur', handleCancel);
    return () => {
      document.removeEventListener('pointermove', handleMove);
      document.removeEventListener('pointerup', handleUp);
      document.removeEventListener('pointercancel', handleCancel);
      document.removeEventListener('keydown', handleEscape);
      window.removeEventListener('blur', handleCancel);
      document.body.classList.remove('is-holding');
      clearHoldIndicators();
    };
  }, [cell.id, endHold]);

  const toggleLayout = () => {
    onChangeLayout(cell.id, layoutIsSideBySide ? 'stacked' : 'side-by-side');
  };

  const jumpToDiagnostic = (line: number, column: number) => {
    const focus = () => {
      const editor = editorRef.current;
      if (!editor) return;
      const offset = diagnosticOffset(cell.source, line, column);
      editor.focus();
      editor.setSelectionRange(offset, offset);
      editor.scrollToLine(line);
    };

    if (view !== 'input') {
      onViewChange(cell.id, 'input');
      onEditingChange(cell.id, true);
      window.setTimeout(focus, 30);
    } else {
      window.requestAnimationFrame(focus);
    }
  };

  const handleDragStart = (event: ReactDragEvent<HTMLSpanElement>) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', cell.id);
    if (cardRef.current) {
      event.dataTransfer.setDragImage(cardRef.current, 18, 18);
    }
    onDragStart(cell.id);
  };

  const handleDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (dragging) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const position: DropPosition = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    if (position !== dropPosition) setDropPosition(position);
  };

  const handleDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDropPosition(null);
  };

  const handleDrop = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    const position = dropPosition ?? 'before';
    setDropPosition(null);
    onDropOn(cell.id, position);
  };

  const handleDragEnd = () => {
    setDropPosition(null);
    onDragEnd();
  };

  const menuItem = (action: () => void) => () => {
    setMenuOpen(false);
    setKindMenuOpen(false);
    action();
  };

  /** Arrow/Home/End navigation inside a role="menu" container. */
  const navigateMenu = (event: ReactKeyboardEvent<HTMLElement>) => {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])'),
    );
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
    else if (event.key === 'ArrowUp')
      next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <section
      ref={setCard}
      className={`cell-card notebook-cell kind-${cell.kind}${dragging ? ' dragging' : ''}${
        dropPosition ? ` drop-${dropPosition}` : ''
      }${active ? ' active' : ''}${collapsed ? ' collapsed' : ''}${
        splitEligible ? ' split' : ''
      }${cell.layout === 'side-by-side' ? ' layout-side' : ''}${holding ? ' holding' : ''}${
        headerIdle && !editing && !menuOpen && !kindMenuOpen ? ' header-idle' : ''
      }`}
      data-cell-id={cell.id}
      aria-label={`${CELL_LABELS[cell.kind]} cell ${index + 1}`}
      onPointerDown={() => onFocusCell(cell.id)}
      onPointerMove={revealHeader}
      onFocus={revealHeader}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: collapse is also in the cell menu and reordering has keyboard arrows on the grip. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the toolbar gestures have keyboard alternatives elsewhere in the cell. */}
      <div
        className="cell-toolbar"
        onClick={handleToolbarClick}
        onPointerDown={handleToolbarPointerDown}
      >
        <div className="cell-heading">
          <span
            className="drag-handle"
            draggable
            role="button"
            tabIndex={0}
            title="Drag to reorder · ↑/↓ to move"
            aria-label="Reorder cell: drag, or press arrow keys"
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
              event.preventDefault();
              onMoveBy(cell.id, event.key === 'ArrowUp' ? -1 : 1);
            }}
          >
            <GripVertical size={14} />
          </span>
          <div className="cell-kind-wrap" ref={kindMenuRef}>
            <button
              type="button"
              className="cell-kind-trigger"
              aria-haspopup="menu"
              aria-expanded={kindMenuOpen}
              title="Change cell type"
              onClick={() => setKindMenuOpen((open) => !open)}
            >
              <span className={`kind-icon ${cell.kind}`}>
                <CellIcon kind={cell.kind} />
              </span>
              <span className="cell-label">{cellEditorLabel(cell.kind)}</span>
              <ChevronDown size={11} className="kind-chevron" />
            </button>
            {kindMenuOpen &&
              kindMenuPos &&
              createPortal(
                <div
                  ref={kindMenuElRef}
                  className="cell-kind-menu"
                  role="menu"
                  aria-label="Cell type"
                  style={{
                    top: kindMenuPos.top,
                    left: kindMenuPos.left,
                    width: kindMenuPos.width,
                    maxHeight: kindMenuPos.maxHeight,
                  }}
                  onKeyDown={navigateMenu}
                >
                  <div className="kind-menu-filter">
                    <input
                      value={kindFilter}
                      onChange={(event) => setKindFilter(event.target.value)}
                      placeholder="Filter types…"
                      aria-label="Filter cell types"
                      spellCheck={false}
                    />
                  </div>
                  {CELL_KINDS.filter((kind) => {
                    const q = kindFilter.trim().toLowerCase();
                    if (!q) return true;
                    const runtime = runtimeFor(kind);
                    return (
                      CELL_LABELS[kind].toLowerCase().includes(q) ||
                      kind.includes(q) ||
                      (runtime?.description.toLowerCase().includes(q) ?? false) ||
                      (runtime?.keywords.toLowerCase().includes(q) ?? false)
                    );
                  }).map((kind) => {
                    const runtime = runtimeFor(kind);
                    const description =
                      kind === 'text'
                        ? 'Plain notes'
                        : kind === 'markdown'
                          ? 'Formatted notes and math'
                          : kind === 'latex'
                            ? 'Compile to PDF'
                            : runtime?.description;
                    return (
                      <button
                        key={kind}
                        type="button"
                        role="menuitemradio"
                        aria-checked={kind === cell.kind}
                        className={kind === cell.kind ? 'on' : ''}
                        onClick={() => {
                          setKindMenuOpen(false);
                          setKindFilter('');
                          onChangeKind(cell.id, kind);
                        }}
                      >
                        <span className={`kind-icon ${kind}`}>
                          <CellIcon kind={kind} size={12} />
                        </span>
                        <span className="kind-menu-text">
                          <span>{CELL_LABELS[kind]}</span>
                          {description && <small>{description}</small>}
                        </span>
                        {kind === cell.kind && <Check size={11} className="kind-check" />}
                      </button>
                    );
                  })}
                </div>,
                document.body,
              )}
          </div>
          <span className="cell-index">#{index + 1}</span>
          {previewable && (
            <span className="preview-tag">
              <Braces size={11} /> PREVIEW
            </span>
          )}
          {collapsed && (
            <span className="cell-summary">
              {cell.source.trim().split('\n')[0] || 'Empty cell'}
            </span>
          )}
        </div>

        <div className="cell-actions">
          {cell.status && runMark !== 'changed' && (
            <span
              className={`cell-status ${cell.status}`}
              title={
                cell.status === 'running'
                  ? 'Running'
                  : cell.status === 'ok'
                    ? 'Last run succeeded'
                    : 'Last run failed'
              }
            >
              {cell.status === 'running' ? (
                <Loader2 size={11} className="spin" />
              ) : cell.status === 'ok' ? (
                <Check size={11} />
              ) : (
                <AlertTriangle size={11} />
              )}
              <span className="cell-status-label">
                {cell.status === 'running' ? 'Running' : cell.status === 'ok' ? 'OK' : 'Error'}
              </span>
            </span>
          )}

          {runMark === 'changed' && (
            <span className="cell-status changed" title={runMarkLabel(runMark)}>
              <i className="dot amber" />
              <span className="cell-status-label">Changed</span>
            </span>
          )}

          {stale && runMark !== 'changed' && (
            <span
              className="cell-status stale"
              title="An earlier cell changed after this ran; rerun for up-to-date results"
            >
              <i className="dot amber" />
              <span className="cell-status-label">Stale</span>
            </span>
          )}

          {(busy || cell.elapsedMs !== undefined) && (
            <span className="elapsed-tag" title={busy ? 'Elapsed time' : 'Last execution time'}>
              {formatDuration(busy ? liveElapsed : (cell.elapsedMs ?? 0))}
            </span>
          )}

          {diagnostics.length > 0 && (
            <button
              type="button"
              className="cell-error-action"
              onClick={() => jumpToDiagnostic(diagnostics[0].line, diagnostics[0].column)}
              title="Jump to the first diagnostic"
            >
              <AlertTriangle size={12} />
              {diagnostics.length} {diagnostics.length === 1 ? 'issue' : 'issues'}
            </button>
          )}

          {configurationError && diagnostics.length === 0 && (
            <button
              type="button"
              className="cell-error-action"
              onClick={() => onOpenSettings(settingsTarget)}
              title={`Open ${settingsTarget} settings to fix this`}
            >
              <Settings2 size={12} /> Settings
            </button>
          )}

          {previewable && (
            <button
              type="button"
              className="icon-only layout-toggle"
              aria-pressed={layoutIsSideBySide}
              title={
                layoutIsSideBySide
                  ? 'Stack editor above preview'
                  : 'Show editor and preview side by side'
              }
              aria-label={
                layoutIsSideBySide
                  ? 'Stack editor above preview'
                  : 'Show editor and preview side by side'
              }
              onClick={toggleLayout}
            >
              {layoutIsSideBySide ? <Columns2 size={13} /> : <Rows2 size={13} />}
            </button>
          )}

          {(previewable || executable || cell.kind === 'latex') && (
            <button
              type="button"
              className={`view-chip${view === 'output' ? ' on' : ''}`}
              aria-pressed={view === 'output'}
              disabled={!hasOutputPane && !busy}
              title={
                !hasOutputPane && !busy
                  ? 'Run to see output (⌥↵)'
                  : view === 'output'
                    ? 'Show input (⌥↵)'
                    : 'Show output (⌥↵)'
              }
              onClick={toggleView}
            >
              {view === 'output' ? 'Input' : 'Output'}
            </button>
          )}

          <button
            type="button"
            className="copy-source icon-only hover-action"
            title="Copy cell source"
            aria-label="Copy cell source"
            onClick={() => onCopyText(cell.source, 'Cell source copied')}
          >
            <ClipboardCopy size={13} />
          </button>

          {executable &&
            (busy ? (
              <button
                type="button"
                className="run cancel"
                onClick={() => onCancel(cell)}
                title="Stop this cell"
              >
                <Square size={11} fill="currentColor" /> Cancel
              </button>
            ) : (
              <button
                type="button"
                className="run"
                onClick={() => onRun(cell)}
                title="Run this cell (⇧↵ or ⌘↵)"
              >
                <Play size={13} fill="currentColor" /> Run
              </button>
            ))}

          {cell.kind === 'latex' && (
            <button
              type="button"
              className="soft"
              onClick={() => onCompile(cell)}
              disabled={busy}
              title="Compile this cell (⇧↵ or ⌘↵)"
            >
              {busy ? <Loader2 size={13} className="spin" /> : <FileDown size={13} />}
              {busy ? 'Compiling' : 'Compile'}
            </button>
          )}

          <div className="cell-menu-wrap" ref={menuRef}>
            <button
              type="button"
              className="icon-only"
              title="Cell options"
              aria-label="Cell options"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MoreHorizontal size={14} />
            </button>
            {menuOpen &&
              menuPos &&
              createPortal(
                <div
                  ref={menuElRef}
                  className="cell-menu"
                  role="menu"
                  aria-label="Cell options"
                  style={{
                    top: menuPos.top,
                    left: menuPos.left,
                    width: menuPos.width,
                    maxHeight: menuPos.maxHeight,
                  }}
                  onKeyDown={navigateMenu}
                >
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy || !canRunFromHere}
                    onClick={menuItem(() => onRunFromHere(cell.id))}
                  >
                    <Play size={13} /> Run from here
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy || !canRunAbove}
                    onClick={menuItem(() => onRunAbove(cell.id))}
                  >
                    <Play size={13} /> Run above
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={menuItem(() => onToggleCollapsed(cell.id))}
                  >
                    {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    {collapsed ? 'Expand cell' : 'Collapse cell'}
                  </button>
                  <div className="cell-menu-separator" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={index === 0}
                    onClick={menuItem(() => onMoveBy(cell.id, -1))}
                  >
                    <ArrowUp size={13} /> Move up
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={index === total - 1}
                    onClick={menuItem(() => onMoveBy(cell.id, 1))}
                  >
                    <ArrowDown size={13} /> Move down
                  </button>
                  <div className="cell-menu-separator" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={menuItem(() => onInsertAt(cell.id, 'above'))}
                  >
                    <Plus size={13} /> Insert above
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={menuItem(() => onInsertAt(cell.id, 'below'))}
                  >
                    <Plus size={13} /> Insert below
                  </button>
                  <div className="cell-menu-separator" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={menuItem(() => onDuplicate(cell.id))}
                  >
                    <CopyPlus size={13} /> Duplicate
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={menuItem(() => onCopyText(cell.source, 'Cell source copied'))}
                  >
                    <ClipboardCopy size={13} /> Copy source
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={menuItem(() =>
                      onCopyText(cellToMarkdown(cell), 'Cell copied as Markdown'),
                    )}
                  >
                    <Braces size={13} /> Copy as Markdown
                  </button>
                  {cell.output !== undefined && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={menuItem(() => onCopyText(cell.output ?? '', 'Output copied'))}
                    >
                      <ClipboardCopy size={13} /> Copy output
                    </button>
                  )}
                  {cell.output !== undefined && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={menuItem(() => onClearOutput(cell.id))}
                    >
                      <Terminal size={13} /> Clear output
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="danger"
                    disabled={total <= 1}
                    onClick={menuItem(() => onDelete(cell.id))}
                  >
                    <Trash2 size={13} /> Delete
                  </button>
                </div>,
                document.body,
              )}
          </div>
        </div>
      </div>

      {!collapsed && (
        <>
          {editorVisible && (
            <>
              <CodeEditor
                ref={setEditor}
                value={cell.source}
                kind={cell.kind}
                placeholderText={placeholder}
                ariaLabel={`${CELL_LABELS[cell.kind]} cell source`}
                diagnostics={diagnostics}
                onChange={(source) => onSourceChange(cell.id, source)}
                onFocusCell={() => onFocusCell(cell.id)}
                onSubmit={() => {
                  if (executable) onRun(cell);
                  else if (cell.kind === 'latex') onCompile(cell);
                }}
                onEscape={() => {
                  onEditingChange(cell.id, false);
                  if (hasOutputPane) onViewChange(cell.id, 'output');
                }}
                onToggleView={toggleView}
              />

              <div className="cell-footer">
                <span>{lineCount} lines</span>
                <span className="cell-footer-meta">
                  {editing && (
                    <button type="button" className="footer-done" onClick={endEditing}>
                      Done
                    </button>
                  )}
                  {awaitingOutput && (
                    <span className="footer-hint">
                      {cell.kind === 'latex' ? 'Compile' : 'Run'} to see output
                    </span>
                  )}
                  <span>{cellEditorLabel(cell.kind)}</span>
                </span>
              </div>
            </>
          )}

          {outputVisible && (previewable || readingText) && (
            // biome-ignore lint/a11y/noStaticElementInteractions: double-click is a pointer shortcut; the header toggle is the keyboard path.
            <div className="preview-card nested" onDoubleClick={beginEditing}>
              <div className={`preview-content ${cell.kind}`}>
                {cell.kind === 'latex' ? (
                  <LatexPreview source={cell.source} />
                ) : cell.kind === 'markdown' ? (
                  <MarkdownPreview source={cell.source} />
                ) : (
                  <p className="text-preview">{cell.source || ' '}</p>
                )}
              </div>
            </div>
          )}

          {cell.output !== undefined && outputVisible && (
            // biome-ignore lint/a11y/noStaticElementInteractions: double-click is a pointer shortcut; the header toggle is the keyboard path.
            <div
              className={`output-card nested${outputStale ? ' stale' : ''}${cell.status === 'error' ? ' error' : ''}`}
              onDoubleClick={beginEditing}
            >
              <div className="output-tools">
                {cell.fromPreviousSession && (
                  <span
                    className="output-origin"
                    title="This output was restored from a previous session. Rerun the cell to refresh it."
                  >
                    previous session
                  </span>
                )}
                {outputStale && (
                  <span
                    className="output-origin"
                    title="This output is from the previous run. Run the cell to refresh it."
                  >
                    from previous run
                  </span>
                )}
                {cell.fromPreviousSession && (executable || cell.kind === 'latex') && (
                  <button
                    type="button"
                    className="output-rerun"
                    title="Rerun this cell"
                    onClick={() => (cell.kind === 'latex' ? onCompile(cell) : onRun(cell))}
                  >
                    Rerun
                  </button>
                )}
                <button
                  type="button"
                  title="Copy output"
                  aria-label="Copy output"
                  onClick={() => onCopyText(cell.output ?? '', 'Output copied')}
                >
                  <ClipboardCopy size={12} />
                </button>
                <button
                  type="button"
                  title={wrapOutput ? 'Disable line wrapping' : 'Wrap lines'}
                  aria-label="Toggle line wrapping"
                  aria-pressed={wrapOutput}
                  className={wrapOutput ? 'on' : ''}
                  onClick={() => setWrapOutput((value) => !value)}
                >
                  <WrapText size={12} />
                </button>
                <button
                  type="button"
                  title={expandOutput ? 'Collapse output' : 'Show full output'}
                  aria-label={expandOutput ? 'Collapse output' : 'Show full output'}
                  aria-pressed={expandOutput}
                  className={expandOutput ? 'on' : ''}
                  onClick={() => setExpandOutput((value) => !value)}
                >
                  {expandOutput ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
                </button>
                <button
                  type="button"
                  title="Clear output"
                  aria-label="Clear output"
                  onClick={() => onClearOutput(cell.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              {cell.displays && <CellDisplays displays={cell.displays} trusted={trusted} />}
              {diagnostics.length > 0 ? (
                <>
                  <div className="diagnostics">
                    {diagnostics.map((diagnostic, diagnosticIndex) => (
                      <div
                        className="diagnostic-row"
                        key={`${diagnostic.line}-${diagnostic.column}-${diagnosticIndex}`}
                      >
                        <button
                          type="button"
                          className={`diagnostic ${diagnostic.severity}`}
                          onClick={() => jumpToDiagnostic(diagnostic.line, diagnostic.column)}
                          title="Jump to this line"
                        >
                          <span className="diagnostic-severity">{diagnostic.severity}</span>
                          <span className="diagnostic-location">
                            {diagnostic.line}:{diagnostic.column}
                          </span>
                          <span className="diagnostic-message">{diagnostic.message}</span>
                        </button>
                        <button
                          type="button"
                          className="diagnostic-copy"
                          title="Copy diagnostic"
                          aria-label="Copy diagnostic"
                          onClick={() =>
                            onCopyText(
                              `${diagnostic.severity}: ${diagnostic.line}:${diagnostic.column}: ${diagnostic.message}`,
                              'Diagnostic copied',
                            )
                          }
                        >
                          <ClipboardCopy size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <details className="raw-output">
                    <summary>Raw output</summary>
                    <pre className={outputClass}>{cell.output}</pre>
                  </details>
                </>
              ) : cell.output.trim() ? (
                <>
                  <pre className={outputClass} ref={outputPreRef} onScroll={handleOutputScroll}>
                    {outputSpans.map((span, spanIndex) => (
                      <span
                        key={spanIndex}
                        style={{
                          color: span.color,
                          fontWeight: span.bold ? 600 : undefined,
                        }}
                      >
                        {span.text}
                      </span>
                    ))}
                  </pre>
                  {outputTruncated && (
                    <button
                      type="button"
                      className="output-more"
                      onClick={() => setExpandOutput(true)}
                    >
                      Show all {outputLineCount} lines <ChevronDown size={12} />
                    </button>
                  )}
                  {expandOutput && outputLineCount > OUTPUT_PREVIEW_LINES && (
                    <button
                      type="button"
                      className="output-more"
                      onClick={() => setExpandOutput(false)}
                    >
                      Show less <ChevronUp size={12} />
                    </button>
                  )}
                </>
              ) : cell.displays?.length ? null : (
                <p className="output-empty">
                  No output yet. {cell.kind === 'latex' ? 'Compile' : 'Run'} the cell to see its
                  result here.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Output streams update the document frequently; memoization keeps untouched
 * cells from re-rendering as long as App passes stable callbacks.
 */
export const CellCard = memo(CellCardComponent);
