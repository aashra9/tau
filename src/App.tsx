import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import {
  Download,
  ExternalLink,
  FileDown,
  FilePlus2,
  FileUp,
  Loader2,
  Moon,
  Plus,
  Settings2,
  Sun,
} from 'lucide-react';
import { AddCellModal } from './components/AddCellModal';
import { CellCard } from './components/CellCard';
import { SettingsModal } from './components/SettingsModal';
import {
  DEFAULT_SETTINGS,
  INITIAL_DOCUMENT,
  createCell,
  documentFilename,
  ensureExtension,
  loadSettings,
  parseDocument,
  saveSettings,
  serializeDocument,
  uid,
} from './lib/document';
import { wrapLatexDocument } from './lib/latex';
import { applyTheme, loadTheme, saveTheme, type Theme } from './lib/theme';
import type {
  Cell,
  CellKind,
  Notice,
  RunResult,
  RuntimeSettings,
  TauDocument,
  ToolStatus,
} from './types';

const IN_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

function downloadFile(name: string, text: string, type = 'application/json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function selectResultOutput(result: RunResult): string {
  return (
    [result.stdout, result.stderr].filter(Boolean).join('\n').trim() ||
    (result.success ? 'Completed successfully.' : 'No output.')
  );
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export default function App() {
  const [doc, setDoc] = useState<TauDocument>(INITIAL_DOCUMENT);
  const [busyCells, setBusyCells] = useState<ReadonlySet<string>>(() => new Set());
  const [docBusy, setDocBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [filePath, setFilePath] = useState('');
  const [pdfPath, setPdfPath] = useState('');
  const [notice, setNotice] = useState<Notice>({
    message: 'Local workspace · execution stays on this Mac',
    tone: 'info',
  });
  const [tools, setTools] = useState<ToolStatus>({
    sage: false,
    python: false,
    lean: false,
    mathlib: false,
    pdflatex: false,
  });
  const [showSettings, setShowSettings] = useState(false);
  const [showAddCell, setShowAddCell] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [settings, setSettings] = useState<RuntimeSettings>(loadSettings);
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorsRef = useRef(new Map<string, HTMLTextAreaElement>());
  const busyRef = useRef<Set<string>>(new Set());
  const docBusyRef = useRef(false);

  const patchCell = useCallback((id: string, patch: Partial<Cell>) => {
    setDoc((previous) => ({
      ...previous,
      cells: previous.cells.map((cell) => (cell.id === id ? { ...cell, ...patch } : cell)),
    }));
  }, []);

  const syncBusy = useCallback(() => {
    setBusyCells(new Set(busyRef.current));
  }, []);

  const beginBusy = useCallback(
    (id: string) => {
      busyRef.current.add(id);
      syncBusy();
    },
    [syncBusy],
  );

  const endBusy = useCallback(
    (id: string) => {
      busyRef.current.delete(id);
      syncBusy();
    },
    [syncBusy],
  );

  const updateTitle = useCallback((title: string) => {
    setDoc((previous) => ({ ...previous, title }));
    setDirty(true);
  }, []);

  const updateSource = useCallback(
    (id: string, source: string) => {
      patchCell(id, { source, output: undefined, status: undefined });
      setDirty(true);
    },
    [patchCell],
  );

  const registerEditor = useCallback((id: string, node: HTMLTextAreaElement | null) => {
    if (node) {
      editorsRef.current.set(id, node);
    } else {
      editorsRef.current.delete(id);
    }
  }, []);

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

  // Probe the configured executables, debouncing while path fields are edited.
  useEffect(() => {
    if (!IN_TAURI) return;
    const timer = window.setTimeout(() => {
      invoke<ToolStatus>('check_tools', {
        sage: settings.sagePath,
        python: settings.pythonPath,
        lean: settings.leanPath,
        leanProject: settings.leanProject,
        pdflatex: settings.latexPath,
      })
        .then(setTools)
        .catch(() =>
          setTools({ sage: false, python: false, lean: false, mathlib: false, pdflatex: false }),
        );
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    settings.sagePath,
    settings.pythonPath,
    settings.leanPath,
    settings.leanProject,
    settings.latexPath,
  ]);

  useEffect(() => {
    if (!dirty) return;
    const warnBeforeClosing = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeClosing);
    return () => window.removeEventListener('beforeunload', warnBeforeClosing);
  }, [dirty]);

  const runCell = useCallback(
    async (cell: Cell) => {
      if (cell.kind !== 'sage' && cell.kind !== 'python' && cell.kind !== 'lean') return;
      if (busyRef.current.has(cell.id)) return;
      const id = cell.id;
      beginBusy(id);
      patchCell(id, { status: 'running', output: 'Running locally…' });
      setNotice({ message: 'Running cell locally…', tone: 'info' });

      try {
        let result: RunResult;
        if (cell.kind === 'sage') {
          result = await invoke<RunResult>('run_sage', {
            code: cell.source,
            executable: settings.sagePath,
            timeoutSecs: settings.timeoutSecs,
          });
        } else if (cell.kind === 'python') {
          result = await invoke<RunResult>('run_python', {
            code: cell.source,
            executable: settings.pythonPath,
            timeoutSecs: settings.timeoutSecs,
          });
        } else {
          result = await invoke<RunResult>('run_lean', {
            code: cell.source,
            executable: settings.leanPath,
            projectDir: settings.leanProject || null,
            timeoutSecs: settings.timeoutSecs,
          });
        }

        patchCell(id, {
          output: selectResultOutput(result),
          status: result.success ? 'ok' : 'error',
        });
        setNotice({
          message: result.timed_out
            ? `Execution stopped after ${settings.timeoutSecs}s`
            : result.success
              ? 'Execution completed'
              : 'Execution returned an error',
          tone: result.success ? 'success' : 'error',
        });
      } catch (error) {
        patchCell(id, { output: String(error), status: 'error' });
        setNotice({ message: 'Execution failed — check runtime settings', tone: 'error' });
      } finally {
        endBusy(id);
      }
    },
    [beginBusy, endBusy, patchCell, settings],
  );

  const compileCell = useCallback(
    async (cell: Cell) => {
      if (cell.kind !== 'latex' || busyRef.current.has(cell.id)) return;
      const id = cell.id;
      beginBusy(id);
      patchCell(id, { status: 'running', output: 'Compiling LaTeX…' });
      setNotice({ message: 'Compiling cell PDF…', tone: 'info' });
      try {
        const result = await invoke<RunResult>('compile_latex', {
          source: wrapLatexDocument(cell.source),
          engine: settings.latexPath,
          timeoutSecs: settings.timeoutSecs,
        });
        patchCell(id, {
          output: selectResultOutput(result),
          status: result.success ? 'ok' : 'error',
        });
        setPdfPath(result.success && result.pdf_path ? result.pdf_path : '');
        setNotice({
          message: result.success ? 'PDF compiled' : 'LaTeX compilation failed',
          tone: result.success ? 'success' : 'error',
        });
      } catch (error) {
        patchCell(id, { output: String(error), status: 'error' });
        setNotice({ message: 'LaTeX compilation failed', tone: 'error' });
      } finally {
        endBusy(id);
      }
    },
    [beginBusy, endBusy, patchCell, settings.latexPath, settings.timeoutSecs],
  );

  const compileDocument = useCallback(async () => {
    if (docBusyRef.current) return;
    const latexCells = doc.cells.filter((cell) => cell.kind === 'latex');
    if (latexCells.length === 0) {
      setNotice({ message: 'Add a LaTeX cell before compiling a PDF', tone: 'error' });
      return;
    }

    const body = latexCells.map((cell) => cell.source).join('\n\n');
    const targetId = latexCells[0].id;
    docBusyRef.current = true;
    setDocBusy(true);
    patchCell(targetId, { status: 'running', output: 'Compiling document PDF…' });
    setNotice({ message: 'Compiling document PDF…', tone: 'info' });

    try {
      const result = await invoke<RunResult>('compile_latex', {
        source: wrapLatexDocument(body),
        engine: settings.latexPath,
        timeoutSecs: settings.timeoutSecs,
      });
      patchCell(targetId, {
        output: selectResultOutput(result),
        status: result.success ? 'ok' : 'error',
      });
      setPdfPath(result.success && result.pdf_path ? result.pdf_path : '');
      setNotice({
        message: result.success ? 'PDF compiled' : 'LaTeX compilation failed',
        tone: result.success ? 'success' : 'error',
      });
    } catch (error) {
      patchCell(targetId, { output: String(error), status: 'error' });
      setNotice({ message: 'LaTeX compilation failed', tone: 'error' });
    } finally {
      docBusyRef.current = false;
      setDocBusy(false);
    }
  }, [doc.cells, patchCell, settings.latexPath, settings.timeoutSecs]);

  const exportTex = useCallback(async () => {
    const body = doc.cells
      .filter((cell) => cell.kind === 'latex')
      .map((cell) => cell.source)
      .join('\n\n');
    const contents = wrapLatexDocument(body);
    const filename = documentFilename(doc.title, 'tex');

    if (!IN_TAURI) {
      downloadFile(filename, contents, 'application/x-tex');
      setNotice({ message: 'Exported .tex', tone: 'success' });
      return;
    }

    try {
      const path = await saveDialog({
        title: 'Export LaTeX source',
        defaultPath: filename,
        filters: [{ name: 'LaTeX source', extensions: ['tex'] }],
      });
      if (!path) return;
      const target = ensureExtension(path, 'tex');
      await invoke('write_document', { path: target, contents });
      setNotice({ message: `Exported to ${target}`, tone: 'success' });
    } catch (error) {
      setNotice({ message: `Could not export LaTeX: ${error}`, tone: 'error' });
    }
  }, [doc.cells, doc.title]);

  const saveDocument = useCallback(async () => {
    const contents = JSON.stringify(serializeDocument(doc), null, 2);
    const filename = documentFilename(doc.title, 'tau');

    if (!IN_TAURI) {
      downloadFile(filename, contents);
      setDirty(false);
      setNotice({ message: 'Document saved', tone: 'success' });
      return;
    }

    try {
      const path = await saveDialog({
        title: 'Save Tau document',
        defaultPath: filePath || filename,
        filters: [{ name: 'Tau document', extensions: ['tau', 'json'] }],
      });
      if (!path) return;
      const target = ensureExtension(path, 'tau');
      await invoke('write_document', { path: target, contents });
      setFilePath(target);
      setDirty(false);
      setNotice({ message: `Saved to ${target}`, tone: 'success' });
    } catch (error) {
      setNotice({ message: `Could not save document: ${error}`, tone: 'error' });
    }
  }, [doc, filePath]);

  const newDocument = useCallback(() => {
    if (dirty && !window.confirm('Discard unsaved changes and start a new document?')) return;
    setDoc({
      ...INITIAL_DOCUMENT,
      cells: INITIAL_DOCUMENT.cells.map((cell) => ({ ...cell })),
    });
    setDirty(false);
    setFilePath('');
    setPdfPath('');
    setNotice({ message: 'New document created', tone: 'success' });
  }, [dirty]);

  const loadDocument = useCallback((text: string, sourcePath = '') => {
    try {
      const parsed = parseDocument(text);
      setDoc(parsed);
      setDirty(false);
      setFilePath(sourcePath);
      setPdfPath('');
      setNotice({ message: 'Document opened', tone: 'success' });
    } catch (error) {
      setNotice({
        message: `Could not open file: ${(error as Error).message}`,
        tone: 'error',
      });
    }
  }, []);

  const openDocument = useCallback(async () => {
    if (!IN_TAURI) {
      fileInputRef.current?.click();
      return;
    }

    try {
      const selection = await openDialog({
        title: 'Open Tau document',
        multiple: false,
        filters: [{ name: 'Tau document', extensions: ['tau', 'json'] }],
      });
      if (!selection || Array.isArray(selection)) return;
      const text = await invoke<string>('read_document', { path: selection });
      loadDocument(text, selection);
    } catch (error) {
      setNotice({ message: `Could not open file: ${error}`, tone: 'error' });
    }
  }, [loadDocument]);

  const handleFilePicked = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadDocument(String(reader.result));
    reader.onerror = () => setNotice({ message: 'Could not read file', tone: 'error' });
    reader.readAsText(file);
    event.target.value = '';
  };

  const openPdf = useCallback(async () => {
    if (!pdfPath) return;
    if (!IN_TAURI) {
      setNotice({ message: pdfPath, tone: 'info' });
      return;
    }
    try {
      await invoke('open_path', { path: pdfPath });
    } catch (error) {
      setNotice({ message: String(error), tone: 'error' });
    }
  }, [pdfPath]);

  const copyOutput = useCallback(async (text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ message: 'Output copied', tone: 'success' });
    } catch {
      setNotice({ message: 'Could not copy output', tone: 'error' });
    }
  }, []);

  const copySource = useCallback(async (text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ message: 'Cell source copied', tone: 'success' });
    } catch {
      setNotice({ message: 'Could not copy cell source', tone: 'error' });
    }
  }, []);

  const addCell = useCallback((kind: CellKind) => {
    const cell = createCell(kind);
    setDoc((previous) => ({ ...previous, cells: [...previous.cells, cell] }));
    setDirty(true);
    window.requestAnimationFrame(() => editorsRef.current.get(cell.id)?.focus());
  }, []);

  const deleteCell = useCallback((id: string) => {
    setDoc((previous) => {
      if (previous.cells.length <= 1) return previous;
      return { ...previous, cells: previous.cells.filter((cell) => cell.id !== id) };
    });
    setDirty(true);
  }, []);

  const duplicateCell = useCallback((id: string) => {
    setDoc((previous) => {
      const index = previous.cells.findIndex((cell) => cell.id === id);
      if (index < 0) return previous;
      const source = previous.cells[index];
      const copy: Cell = {
        id: uid(),
        kind: source.kind,
        source: source.source,
      };
      const cells = [...previous.cells];
      cells.splice(index + 1, 0, copy);
      return { ...previous, cells };
    });
    setDirty(true);
  }, []);

  const clearCellOutput = useCallback(
    (id: string) => {
      patchCell(id, { output: undefined, status: undefined });
    },
    [patchCell],
  );

  const moveCellTo = useCallback(
    (sourceId: string, targetId: string, position: 'before' | 'after') => {
      if (sourceId === targetId) return;
      setDoc((previous) => {
        const from = previous.cells.findIndex((cell) => cell.id === sourceId);
        if (from < 0) return previous;
        const cells = [...previous.cells];
        const [moved] = cells.splice(from, 1);
        const target = cells.findIndex((cell) => cell.id === targetId);
        if (target < 0) return previous;
        cells.splice(position === 'after' ? target + 1 : target, 0, moved);
        return { ...previous, cells };
      });
      setDirty(true);
    },
    [],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && showSettings) {
        setShowSettings(false);
        return;
      }
      if (event.key === 'Escape' && showAddCell) {
        setShowAddCell(false);
        return;
      }
      if (!event.metaKey && !event.ctrlKey) return;

      if (event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveDocument();
      } else if (event.key.toLowerCase() === 'o') {
        event.preventDefault();
        void openDocument();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openDocument, saveDocument, showAddCell, showSettings]);

  const runtimes = [
    ['SageMath', tools.sage],
    ['Python', tools.python],
    ['Lean 4', tools.lean],
    ['LaTeX', tools.pdflatex],
  ] as const;
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  const hasLatex = doc.cells.some((cell) => cell.kind === 'latex');
  const noticeTone = notice.tone;

  return (
    <div className="app">
      <aside className="sidebar" aria-label="Workspace">
        <div className="brand">
          <div className="brandmark">τ</div>
          <div className="brand-text">
            <b>Tau</b>
            <small>MATHEMATICAL WORKSPACE</small>
          </div>
        </div>

        <button
          type="button"
          className="add-cell-trigger"
          onClick={() => setShowAddCell(true)}
          title="Add a cell"
        >
          <Plus size={15} /> Add cell
        </button>

        <section className="side-section">
          <span className="side-label">RUNTIMES</span>
          <div className="runtime-list" aria-label="Local runtimes">
            {runtimes.map(([label, available]) => (
              <span
                key={label}
                className={`runtime-row ${available ? 'on' : ''}`}
                title={available ? `${label} detected` : `${label} not detected`}
              >
                <i className={available ? 'dot green' : 'dot'} />
                <span>{label}</span>
                <small>{available ? 'ready' : 'missing'}</small>
              </span>
            ))}
          </div>
        </section>

        <section className="side-section">
          <span className="side-label">WORKSPACE</span>
          <div className="side-actions">
            <button type="button" onClick={newDocument} title="New document">
              <FilePlus2 size={14} />
              <span>New document</span>
            </button>
            <button
              type="button"
              onClick={() => setTheme(nextTheme)}
              title={`Switch to ${nextTheme} mode`}
            >
              {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
              <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
            </button>
            <button type="button" onClick={() => setShowSettings(true)} title="Runtime settings">
              <Settings2 size={14} />
              <span>Runtime settings</span>
            </button>
          </div>
        </section>

        <div className="side-spacer" />

        <p className="shortcut-hint">
          <kbd>⌘S</kbd> save · <kbd>⌘O</kbd> open
          <br />
          <kbd>⌘↵</kbd> run or compile
          <br />
          Drag <b>⠿</b> to reorder cells
        </p>
        <span className="side-version">TAU 0.1.0 · LOCAL-FIRST</span>
      </aside>

      <div className="app-main">
        <input
          ref={fileInputRef}
          type="file"
          accept=".tau,.json"
          onChange={handleFilePicked}
          hidden
        />

        <header className="topbar">
          <div className="document-title">
            <span className="eyebrow">NOTEBOOK</span>
            <input
              value={doc.title}
              onChange={(event) => updateTitle(event.target.value)}
              aria-label="Document title"
            />
            <div className="doc-meta">
              <span>
                {doc.cells.length} {doc.cells.length === 1 ? 'cell' : 'cells'}
              </span>
              <span className={`saved ${dirty ? 'dirty' : ''}`}>
                {dirty ? 'Unsaved changes' : filePath ? baseName(filePath) : 'Local document'}
              </span>
            </div>
          </div>

          <div className="top-actions">
            <button type="button" onClick={() => void saveDocument()} title="Save document (⌘S)">
              <Download size={14} /> Save
            </button>
            <button type="button" onClick={() => void openDocument()} title="Open document (⌘O)">
              <FileUp size={14} /> Open
            </button>
            <span className="top-divider" />
            <button type="button" onClick={() => void exportTex()} disabled={!hasLatex}>
              <Download size={14} /> Export .tex
            </button>
            <button
              type="button"
              onClick={() => void compileDocument()}
              disabled={docBusy || !hasLatex}
            >
              {docBusy ? <Loader2 size={14} className="spin" /> : <FileDown size={14} />}
              {docBusy ? 'Compiling' : 'Compile PDF'}
            </button>
            {pdfPath && (
              <button type="button" onClick={() => void openPdf()} title={pdfPath}>
                <ExternalLink size={14} /> Open PDF
              </button>
            )}
          </div>
        </header>

        <main className="main notebook">
          <div className="cells">
            {doc.cells.map((cell, index) => (
              <CellCard
                key={cell.id}
                cell={cell}
                index={index}
                total={doc.cells.length}
                busy={busyCells.has(cell.id)}
                dragging={draggingId === cell.id}
                onSourceChange={updateSource}
                onRun={(target) => void runCell(target)}
                onCompile={(target) => void compileCell(target)}
                onDelete={deleteCell}
                onDragStart={setDraggingId}
                onDragEnd={() => setDraggingId(null)}
                onDropOn={(targetId, position) => {
                  if (draggingId) moveCellTo(draggingId, targetId, position);
                  setDraggingId(null);
                }}
                onDuplicate={duplicateCell}
                onClearOutput={clearCellOutput}
                onCopySource={(text) => void copySource(text)}
                onCopyOutput={(text) => void copyOutput(text)}
                registerEditor={registerEditor}
              />
            ))}
          </div>

          <div className="statusbar">
            <span className={`notice ${noticeTone}`} role="status" aria-live="polite">
              <i
                className={
                  noticeTone === 'error'
                    ? 'dot red'
                    : noticeTone === 'success'
                      ? 'dot green'
                      : 'dot'
                }
              />
              {notice.message}
            </span>
            <span>TAU 0.1.0 · OFFLINE-FIRST</span>
          </div>
        </main>
      </div>

      {showSettings && (
        <SettingsModal
          settings={settings}
          tools={tools}
          onChange={(patch) => setSettings((previous) => ({ ...previous, ...patch }))}
          onReset={() => {
            setSettings({ ...DEFAULT_SETTINGS });
            setNotice({ message: 'Runtime settings reset', tone: 'info' });
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showAddCell && (
        <AddCellModal
          onPick={(kind) => {
            addCell(kind);
            setShowAddCell(false);
          }}
          onClose={() => setShowAddCell(false)}
        />
      )}
    </div>
  );
}
