import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  AlertTriangle,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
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
  Settings2,
  Square,
  Terminal,
  Trash2,
  WrapText,
} from 'lucide-react';
import type { Cell, CellKind } from '../types';
import { CELL_KINDS, CELL_LABELS, cellEditorLabel } from '../lib/document';
import { parseAnsi } from '../lib/ansi';
import { diagnosticOffset, parseLeanDiagnostics } from '../lib/lean';
import { CellIcon } from './CellIcon';
import { LatexPreview, MarkdownPreview } from './Previews';

type DropPosition = 'before' | 'after';

interface CellCardProps {
  cell: Cell;
  index: number;
  total: number;
  busy: boolean;
  dragging: boolean;
  active: boolean;
  readingMode: boolean;
  collapsed: boolean;
  onSourceChange: (id: string, source: string) => void;
  onRun: (cell: Cell) => void;
  onCancel: (cell: Cell) => void;
  onCompile: (cell: Cell) => void;
  onRunFromHere: (id: string) => void;
  onRunAbove: (id: string) => void;
  onOpenSettings: (tab: 'runtimes' | 'lean' | 'latex') => void;
  onToggleCollapsed: (id: string) => void;
  onDelete: (id: string) => void;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onDropOn: (id: string, position: DropPosition) => void;
  onDuplicate: (id: string) => void;
  onChangeKind: (id: string, kind: CellKind) => void;
  onClearOutput: (id: string) => void;
  onCopySource: (text: string) => void;
  onCopyOutput: (text: string) => void;
  onFocusCell: (id: string) => void;
  registerEditor: (id: string, node: HTMLTextAreaElement | null) => void;
  registerCard: (id: string, node: HTMLElement | null) => void;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function CellCard({
  cell,
  index,
  total,
  busy,
  dragging,
  active,
  readingMode,
  collapsed,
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
  onDuplicate,
  onChangeKind,
  onClearOutput,
  onCopySource,
  onCopyOutput,
  onFocusCell,
  registerEditor,
  registerCard,
}: CellCardProps) {
  const [showInput, setShowInput] = useState(true);
  const [showOutput, setShowOutput] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [wrapOutput, setWrapOutput] = useState(true);
  const [dropPosition, setDropPosition] = useState<DropPosition | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);

  const executable = cell.kind === 'sage' || cell.kind === 'python' || cell.kind === 'lean';
  const previewable = cell.kind === 'markdown' || cell.kind === 'latex';
  const editorVisible = showInput && !readingMode && !collapsed;
  const lineCount = cell.source.split('\n').length;
  const rows = Math.min(20, Math.max(4, lineCount + 1));
  const placeholder =
    cell.kind === 'text'
      ? 'Write plain text here…'
      : cell.kind === 'markdown'
        ? 'Write Markdown here…'
        : 'Write your mathematics here…';
  const statusDot = cell.status === 'ok' ? 'green' : cell.status === 'error' ? 'red' : '';
  const settingsTarget: 'runtimes' | 'lean' | 'latex' =
    cell.kind === 'lean' ? 'lean' : cell.kind === 'latex' ? 'latex' : 'runtimes';
  const configurationError =
    cell.status === 'error' &&
    /not found|no such file|command not found|executable|mathlib|olean|enoent|spawn|path/i.test(
      cell.output ?? '',
    );
  const diagnostics =
    cell.kind === 'lean' && cell.output ? parseLeanDiagnostics(cell.output) : [];
  const outputSpans = cell.output ? parseAnsi(cell.output) : [];

  const setCard = useCallback(
    (node: HTMLElement | null) => {
      cardRef.current = node;
      registerCard(cell.id, node);
    },
    [cell.id, registerCard],
  );

  const setEditor = useCallback(
    (node: HTMLTextAreaElement | null) => {
      editorRef.current = node;
      registerEditor(cell.id, node);
    },
    [cell.id, registerEditor],
  );

  useEffect(() => {
    if (!menuOpen) return;
    const closeMenu = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
        setConvertOpen(false);
      }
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

  const jumpToDiagnostic = (line: number, column: number) => {
    const focus = () => {
      const editor = editorRef.current;
      if (!editor) return;
      const offset = diagnosticOffset(cell.source, line, column);
      editor.focus();
      editor.setSelectionRange(offset, offset);
      const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight) || 18;
      editor.scrollTop = Math.max(0, (line - 3) * lineHeight);
    };

    if (!showInput) {
      setShowInput(true);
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
    setConvertOpen(false);
    action();
  };

  return (
    <section
      ref={setCard}
      className={`cell-card notebook-cell kind-${cell.kind}${dragging ? ' dragging' : ''}${
        dropPosition ? ` drop-${dropPosition}` : ''
      }${active ? ' active' : ''}${collapsed ? ' collapsed' : ''}${
        previewable && editorVisible ? ' split' : ''
      }`}
      aria-label={`${CELL_LABELS[cell.kind]} cell ${index + 1}`}
      onPointerDown={() => onFocusCell(cell.id)}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="cell-toolbar">
        <div className="cell-heading">
          <button
            type="button"
            className="collapse-toggle icon-only"
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand cell' : 'Collapse cell'}
            title={collapsed ? 'Expand cell' : 'Collapse cell'}
            onClick={() => onToggleCollapsed(cell.id)}
          >
            {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          </button>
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
          {collapsed && (
            <span className="cell-summary">
              {cell.source.trim().split('\n')[0] || 'Empty cell'}
            </span>
          )}
        </div>

        <div className="cell-actions">
          {cell.status && (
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

          {cell.elapsedMs !== undefined && (
            <span className="elapsed-tag" title="Last execution time">
              {formatDuration(cell.elapsedMs)}
            </span>
          )}

          {configurationError && (
            <button
              type="button"
              className="cell-error-action"
              onClick={() => onOpenSettings(settingsTarget)}
              title={`Open ${settingsTarget} settings to fix this`}
            >
              <Settings2 size={12} /> Settings
            </button>
          )}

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

          <button
            type="button"
            className="copy-source icon-only hover-action"
            title="Copy cell source"
            aria-label="Copy cell source"
            onClick={() => onCopySource(cell.source)}
          >
            <ClipboardCopy size={13} />
          </button>

          {cell.output !== undefined && (
            <button
              type="button"
              className={`output-chip${showOutput ? ' on' : ''}`}
              onClick={() => setShowOutput((visible) => !visible)}
              aria-pressed={showOutput}
              title={showOutput ? 'Hide output' : 'Show output'}
            >
              <Terminal size={12} /> OUTPUT <i className={`dot ${statusDot}`} />
              {showOutput ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          )}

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
              <button type="button" className="run" onClick={() => onRun(cell)}>
                <Play size={13} fill="currentColor" /> Run
              </button>
            ))}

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
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy}
                  onClick={menuItem(() => onRunFromHere(cell.id))}
                >
                  <Play size={13} /> Run from here
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy}
                  onClick={menuItem(() => onRunAbove(cell.id))}
                >
                  <Play size={13} /> Run above
                </button>
                <div className="cell-menu-separator" role="separator" />
                <button type="button" role="menuitem" onClick={menuItem(() => onDuplicate(cell.id))}>
                  <CopyPlus size={13} /> Duplicate
                </button>
                <button
                  type="button"
                  role="menuitem"
                  aria-expanded={convertOpen}
                  onClick={() => setConvertOpen((open) => !open)}
                >
                  <CellIcon kind={cell.kind} size={13} /> Convert to…
                  <ChevronDown size={11} className="menu-chevron" />
                </button>
                {convertOpen && (
                  <div className="cell-menu-kinds">
                    {CELL_KINDS.filter((kind) => kind !== cell.kind).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        role="menuitem"
                        onClick={menuItem(() => onChangeKind(cell.id, kind))}
                      >
                        {CELL_LABELS[kind]}
                      </button>
                    ))}
                  </div>
                )}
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

      {!collapsed && (
        <>
          {editorVisible && (
            <>
              <textarea
                ref={setEditor}
                spellCheck={false}
                value={cell.source}
                onChange={(event) => onSourceChange(cell.id, event.target.value)}
                onFocus={() => onFocusCell(cell.id)}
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
              <div className="output-tools">
                <button
                  type="button"
                  title="Copy output"
                  aria-label="Copy output"
                  onClick={() => onCopyOutput(cell.output ?? '')}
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
              </div>
              {diagnostics.length > 0 ? (
                <>
                  <div className="diagnostics">
                    {diagnostics.map((diagnostic, diagnosticIndex) => (
                      <button
                        key={`${diagnostic.line}-${diagnostic.column}-${diagnosticIndex}`}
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
                    ))}
                  </div>
                  <details className="raw-output">
                    <summary>Raw output</summary>
                    <pre className={wrapOutput ? 'wrap' : ''}>{cell.output}</pre>
                  </details>
                </>
              ) : cell.output.trim() ? (
                <pre className={wrapOutput ? 'wrap' : ''}>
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
              ) : (
                <p className="output-empty">No output yet. Run the cell to see its result here.</p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
