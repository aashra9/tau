import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Braces,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  CopyPlus,
  Eye,
  EyeOff,
  FileDown,
  GripVertical,
  Loader2,
  MoreHorizontal,
  Play,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { Cell } from '../types';
import { CELL_LABELS, cellEditorLabel } from '../lib/document';
import { CellIcon } from './CellIcon';
import { LatexPreview, MarkdownPreview } from './Previews';

type DropPosition = 'before' | 'after';

interface CellCardProps {
  cell: Cell;
  index: number;
  total: number;
  busy: boolean;
  dragging: boolean;
  onSourceChange: (id: string, source: string) => void;
  onRun: (cell: Cell) => void;
  onCompile: (cell: Cell) => void;
  onDelete: (id: string) => void;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onDropOn: (id: string, position: DropPosition) => void;
  onDuplicate: (id: string) => void;
  onClearOutput: (id: string) => void;
  onCopySource: (text: string) => void;
  onCopyOutput: (text: string) => void;
  registerEditor: (id: string, node: HTMLTextAreaElement | null) => void;
}

export function CellCard({
  cell,
  index,
  total,
  busy,
  dragging,
  onSourceChange,
  onRun,
  onCompile,
  onDelete,
  onDragStart,
  onDragEnd,
  onDropOn,
  onDuplicate,
  onClearOutput,
  onCopySource,
  onCopyOutput,
  registerEditor,
}: CellCardProps) {
  const [showInput, setShowInput] = useState(true);
  const [showOutput, setShowOutput] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dropPosition, setDropPosition] = useState<DropPosition | null>(null);
  const cardRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const executable = cell.kind === 'sage' || cell.kind === 'python' || cell.kind === 'lean';
  const previewable = cell.kind === 'markdown' || cell.kind === 'latex';
  const lineCount = cell.source.split('\n').length;
  const rows = Math.min(20, Math.max(4, lineCount + 1));
  const placeholder =
    cell.kind === 'text'
      ? 'Write plain text here…'
      : cell.kind === 'markdown'
        ? 'Write Markdown here…'
        : 'Write your mathematics here…';
  const statusDot =
    cell.status === 'ok' ? 'green' : cell.status === 'error' ? 'red' : '';

  const setEditor = useCallback(
    (node: HTMLTextAreaElement | null) => {
      registerEditor(cell.id, node);
    },
    [cell.id, registerEditor],
  );

  useEffect(() => {
    if (!menuOpen) return;
    const closeMenu = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeMenu);
    return () => document.removeEventListener('pointerdown', closeMenu);
  }, [menuOpen]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (executable) {
        onRun(cell);
      } else if (cell.kind === 'latex') {
        onCompile(cell);
      }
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
    const position: DropPosition =
      event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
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
    action();
  };

  return (
    <section
      ref={cardRef}
      className={`cell-card notebook-cell${dragging ? ' dragging' : ''}${
        dropPosition ? ` drop-${dropPosition}` : ''
      }`}
      aria-label={`${CELL_LABELS[cell.kind]} cell ${index + 1}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="cell-toolbar">
        <div className="cell-heading">
          <span
            className="drag-handle"
            draggable
            role="button"
            tabIndex={-1}
            title="Drag to reorder"
            aria-label="Drag to reorder cell"
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            <GripVertical size={14} />
          </span>
          <span className={`kind-icon ${cell.kind}`}>
            <CellIcon kind={cell.kind} />
          </span>
          <span className="cell-label">{cellEditorLabel(cell.kind)}</span>
          <span className="cell-index">#{index + 1}</span>
          {previewable && (
            <span className="preview-tag">
              <Braces size={11} /> PREVIEW
            </span>
          )}
        </div>

        <div className="cell-actions">
          <button
            type="button"
            className="visibility-toggle icon-only"
            title={showInput ? 'Hide cell source' : 'Show cell source'}
            aria-label={showInput ? 'Hide cell source' : 'Show cell source'}
            aria-pressed={!showInput}
            onClick={() => setShowInput((visible) => !visible)}
          >
            {showInput ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>

          {cell.output !== undefined && (
            <button
              type="button"
              className={`output-chip${showOutput ? ' on' : ''}`}
              onClick={() => setShowOutput((visible) => !visible)}
              aria-expanded={showOutput}
              title={showOutput ? 'Hide output' : 'Show output'}
            >
              <Terminal size={12} /> OUTPUT <i className={`dot ${statusDot}`} />
              {showOutput ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          )}

          {executable && (
            <button type="button" className="run" onClick={() => onRun(cell)} disabled={busy}>
              {busy ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <Play size={13} fill="currentColor" />
              )}
              {busy ? 'Running' : 'Run'}
            </button>
          )}

          {cell.kind === 'latex' && (
            <button type="button" onClick={() => onCompile(cell)} disabled={busy}>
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
            {menuOpen && (
              <div className="cell-menu" role="menu">
                <button type="button" role="menuitem" onClick={menuItem(() => onDuplicate(cell.id))}>
                  <CopyPlus size={13} /> Duplicate
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={menuItem(() => onCopySource(cell.source))}
                >
                  <ClipboardCopy size={13} /> Copy source
                </button>
                {cell.output !== undefined && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={menuItem(() => onCopyOutput(cell.output ?? ''))}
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
              </div>
            )}
          </div>
        </div>
      </div>

      {showInput && (
        <>
          <textarea
            ref={setEditor}
            spellCheck={false}
            value={cell.source}
            onChange={(event) => onSourceChange(cell.id, event.target.value)}
            onKeyDown={handleKeyDown}
            rows={rows}
            className={`code-editor ${cell.kind}`}
            placeholder={placeholder}
            aria-label={`${CELL_LABELS[cell.kind]} cell source`}
          />

          <div className="cell-footer">
            <span>{lineCount} lines</span>
            <span>{cellEditorLabel(cell.kind)}</span>
          </div>
        </>
      )}

      {previewable && (
        <div className="preview-card nested">
          <div className={`preview-content ${cell.kind}`}>
            {cell.kind === 'latex' ? (
              <LatexPreview source={cell.source} />
            ) : (
              <MarkdownPreview source={cell.source} />
            )}
          </div>
        </div>
      )}

      {cell.output !== undefined && showOutput && (
        <div className="output-card nested">
          <pre>{cell.output}</pre>
        </div>
      )}
    </section>
  );
}
