import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { check as checkForUpdate } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import {
  BookOpen,
  ClipboardCopy,
  Command,
  Download,
  ExternalLink,
  FileDown,
  FilePlus2,
  FileUp,
  History,
  Keyboard,
  Loader2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  Printer,
  Redo2,
  RefreshCw,
  RotateCcw,
  Rows3,
  Search,
  Settings2,
  Square,
  Sun,
  Undo2,
  X,
} from 'lucide-react';
import { CellCard } from './components/CellCard';
import { CellIcon } from './components/CellIcon';
import { CommandPalette, type CommandAction } from './components/CommandPalette';
import { ConfirmModal, type ConfirmOptions } from './components/ConfirmModal';
import { NotebookSearch } from './components/NotebookSearch';
import { SettingsModal, DEFAULT_SETTINGS_TAB, type SettingsTab } from './components/SettingsModal';
import { ShortcutCheatSheet } from './components/ShortcutCheatSheet';
import { ToastStack, type Toast } from './components/ToastStack';
import { loadPreference, savePreference } from './lib/preferences';
import { useTheme } from './hooks/useTheme';
import { useAutoSave } from './hooks/useAutoSave';
import {
  CELL_LABELS,
  DEFAULT_SETTINGS,
  cloneExampleDocument,
  createBlankDocument,
  createCell,
  documentFilename,
  ensureExtension,
  isFreshNotebook,
  loadSettings,
  parseDocument,
  saveSettings,
  serializeDocument,
  uid,
} from './lib/document';
import { buildSearchMatches, type SearchMatch } from './lib/search';
import { RUNTIMES, runtimeFor } from './lib/runtimes';
import {
  isDiskConflict,
  knownDocumentStamp,
  readDocumentText,
  restoreDocumentStamp,
  writeDocumentText,
} from './lib/documentIO';
import { trimHistory } from './lib/history';
import { STORAGE_KEYS } from './lib/storageKeys';
import { mergeLeanSources, remapLeanOutput } from './lib/leanContext';
import { mergeScriptSources, remapScriptOutput } from './lib/scriptContext';
import {
  addRecentDocument,
  loadRecentDocuments,
  removeRecentDocument,
  saveRecentDocuments,
  type RecentDocument,
} from './lib/recentDocs';
import {
  cellRunMark,
  changedCellIds,
  isRunnableCell,
  runMarkLabel,
  staleCellIds,
} from './lib/runState';
import { wrapLatexDocument } from './lib/latex';
import { documentToMarkdown, type MarkdownExportOptions } from './lib/exportMarkdown';
import { STARTER_TEMPLATES, type StarterTemplate } from './lib/templates';
import { clearDraft, loadDraft, saveDraft, type Draft } from './lib/draft';
import { APP_VERSION } from './lib/version';
import type {
  Cell,
  CellKind,
  CellLayout,
  Notice,
  RunResult,
  RuntimeSettings,
  TauDocument,
  ToolStatus,
} from './types';

const IN_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** Which backend session each executable cell kind uses. */
const SESSION_RUNTIMES: Partial<Record<CellKind, { runtime: string; label: string }>> =
  Object.fromEntries(
    RUNTIMES.filter((runtime) => runtime.session).map((runtime) => [
      runtime.kind,
      { runtime: runtime.session as string, label: runtime.label },
    ]),
  );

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
  const text = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
  if (text) return text;
  // Displays render on their own; do not add a placeholder line under them.
  if (result.displays?.length) return '';
  return result.success ? 'Completed successfully.' : 'No output.';
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export default function App() {
  const [doc, setDoc] = useState<TauDocument>(createBlankDocument);
  const [busyCells, setBusyCells] = useState<ReadonlySet<string>>(() => new Set());
  const [docBusy, setDocBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [trusted, setTrusted] = useState(true);
  const trustedRef = useRef(true);
  const setTrust = useCallback((value: boolean) => {
    trustedRef.current = value;
    setTrusted(value);
  }, []);
  const [filePath, setFilePath] = useState('');
  const [pdfPath, setPdfPath] = useState('');
  const [notice, setNotice] = useState<Notice>({
    message: 'Local workspace · execution stays on this Mac',
    tone: 'info',
  });
  const [tools, setTools] = useState<ToolStatus>({
    sage: false,
    python: false,
    macaulay2: false,
    polymake: false,
    oscar: false,
    z3: false,
    lean: false,
    dafny: false,
    verilog: false,
    mathlib: false,
    pdflatex: false,
  });
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(DEFAULT_SETTINGS_TAB);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [pendingDraft, setPendingDraft] = useState<Draft | null>(null);
  const [recentDocs, setRecentDocs] = useState<RecentDocument[]>(loadRecentDocuments);
  const [runSources, setRunSources] = useState<Record<string, string>>({});
  const runSourcesRef = useRef<Record<string, string>>({});
  const [historyStats, setHistoryStats] = useState({ past: 0, future: 0 });
  const [runningAll, setRunningAll] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchFlashId, setSearchFlashId] = useState<string | null>(null);
  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [savedFlash, setSavedFlash] = useState(false);
  const [autoSave, setAutoSave] = useState(() =>
    loadPreference<boolean>(STORAGE_KEYS.autoSave, false),
  );
  const [firstRunDismissed, setFirstRunDismissed] = useState(() =>
    loadPreference(STORAGE_KEYS.firstRunHint, false),
  );
  const [activeCellId, setActiveCellId] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    loadPreference(STORAGE_KEYS.sidebarCollapsed, false),
  );
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    loadPreference(STORAGE_KEYS.sidebarWidth, 204),
  );
  const [density, setDensity] = useState<'compact' | 'comfortable'>(() =>
    loadPreference(STORAGE_KEYS.density, 'compact'),
  );
  const [readingMode, setReadingMode] = useState(() =>
    loadPreference(STORAGE_KEYS.readingMode, false),
  );
  const [collapsedCells, setCollapsedCells] = useState<string[]>(() =>
    loadPreference<string[]>(STORAGE_KEYS.collapsedCells, []),
  );
  const [defaultCellLayout, setDefaultCellLayout] = useState<CellLayout | 'auto'>(() => {
    const stored = loadPreference<string>(STORAGE_KEYS.defaultCellLayout, 'auto');
    return stored === 'stacked' || stored === 'side-by-side' ? stored : 'auto';
  });
  const [outlineFilter, setOutlineFilter] = useState('');
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirmState, setConfirmState] = useState<
    (ConfirmOptions & { resolve: (value: boolean) => void }) | null
  >(null);
  const [settings, setSettings] = useState<RuntimeSettings>(loadSettings);
  const [theme, setTheme] = useTheme();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorsRef = useRef(new Map<string, HTMLTextAreaElement>());
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const busyRef = useRef<Set<string>>(new Set());
  const docBusyRef = useRef(false);
  const docRef = useRef(doc);
  const historyRef = useRef<{ past: TauDocument[]; future: TauDocument[] }>({
    past: [],
    future: [],
  });
  const focusedCellRef = useRef<string | null>(null);
  const runIdsRef = useRef(new Map<string, string>());
  const docRunIdRef = useRef<string | null>(null);
  const sessionRef = useRef(uid());
  const runningAllRef = useRef(false);
  const runAllCancelledRef = useRef(false);
  const wasDirtyRef = useRef(false);
  const draftWarnedRef = useRef(false);
  const dirtyRef = useRef(dirty);
  const savedFlashTimer = useRef<number | null>(null);
  const streamBuffersRef = useRef(new Map<string, string[]>());
  const streamFlushRef = useRef<number | null>(null);
  const kernelResetRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    docRef.current = doc;
  }, [doc]);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  const patchCell = useCallback((id: string, patch: Partial<Cell>) => {
    setDoc((previous) => {
      const next = {
        ...previous,
        cells: previous.cells.map((cell) => (cell.id === id ? { ...cell, ...patch } : cell)),
      };
      docRef.current = next;
      return next;
    });
  }, []);

  /**
   * Batch streamed output into short animation frames instead of updating the
   * document once per line. Chunks are collected as arrays so a large chunk
   * never causes a string copy per event.
   */
  const flushStreamOutput = useCallback(() => {
    streamFlushRef.current = null;
    const buffers = streamBuffersRef.current;
    if (buffers.size === 0) return;
    streamBuffersRef.current = new Map();
    setDoc((previous) => {
      let changed = false;
      const cells = previous.cells.map((cell) => {
        const chunks = buffers.get(cell.id);
        if (!chunks || chunks.length === 0) return cell;
        changed = true;
        const current = cell.output === 'Running locally…' ? '' : (cell.output ?? '');
        return { ...cell, output: `${current}${chunks.join('')}`.slice(-2_000_000) };
      });
      if (!changed) return previous;
      const next = { ...previous, cells };
      docRef.current = next;
      return next;
    });
  }, []);

  const queueStreamOutput = useCallback(
    (id: string, chunk: string) => {
      if (!chunk) return;
      const buffers = streamBuffersRef.current;
      const existing = buffers.get(id);
      if (existing) existing.push(chunk);
      else buffers.set(id, [chunk]);
      if (streamFlushRef.current === null) {
        streamFlushRef.current = window.setTimeout(flushStreamOutput, 60);
      }
    },
    [flushStreamOutput],
  );

  /** Drop buffered output for a cell; the final result is authoritative. */
  const discardStreamOutput = useCallback((id: string) => {
    streamBuffersRef.current.delete(id);
  }, []);

  const resetStreamBuffers = useCallback(() => {
    streamBuffersRef.current.clear();
    if (streamFlushRef.current !== null) {
      window.clearTimeout(streamFlushRef.current);
      streamFlushRef.current = null;
    }
  }, []);

  useEffect(() => resetStreamBuffers, [resetStreamBuffers]);

  const syncHistory = useCallback(() => {
    setHistoryStats({
      past: historyRef.current.past.length,
      future: historyRef.current.future.length,
    });
  }, []);

  const pushToast = useCallback((toast: Omit<Toast, 'id'>) => {
    setToasts((previous) => [...previous, { ...toast, id: uid() }]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const flashSaved = useCallback(() => {
    if (savedFlashTimer.current !== null) window.clearTimeout(savedFlashTimer.current);
    setSavedFlash(true);
    savedFlashTimer.current = window.setTimeout(() => {
      savedFlashTimer.current = null;
      setSavedFlash(false);
    }, 1800);
  }, []);

  const askConfirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setConfirmState({ ...options, resolve });
      }),
    [],
  );

  const resolveConfirm = (value: boolean) => {
    confirmState?.resolve(value);
    setConfirmState(null);
  };

  const openSettings = useCallback((tab: SettingsTab = DEFAULT_SETTINGS_TAB) => {
    setSettingsTab(tab);
    setShowSettings(true);
  }, []);

  const checkForUpdates = useCallback(async () => {
    if (!IN_TAURI) {
      setNotice({
        message: 'Update checks are only available in the desktop app',
        tone: 'info',
      });
      return;
    }
    try {
      setNotice({ message: 'Checking for updates…', tone: 'info' });
      const update = await checkForUpdate();
      if (!update) {
        setNotice({ message: `Tau ${APP_VERSION} is up to date`, tone: 'success' });
        return;
      }
      const install = await askConfirm({
        title: `Install Tau ${update.version}?`,
        message: `You have ${APP_VERSION}. Tau ${update.version} will download now; the app restarts when it is ready.`,
        confirmLabel: 'Install update',
      });
      if (!install) {
        setNotice({ message: `Update to ${update.version} skipped`, tone: 'info' });
        return;
      }
      setNotice({ message: `Downloading Tau ${update.version}…`, tone: 'info' });
      await update.downloadAndInstall();
      await relaunch();
    } catch (error) {
      setNotice({ message: `Update check failed: ${error}`, tone: 'error' });
    }
  }, [askConfirm]);

  const registerCard = useCallback((id: string, node: HTMLElement | null) => {
    if (node) {
      cardRefs.current.set(id, node);
    } else {
      cardRefs.current.delete(id);
    }
  }, []);

  const goToCell = useCallback((id: string) => {
    cardRefs.current.get(id)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    editorsRef.current.get(id)?.focus();
    setActiveCellId(id);
  }, []);

  /** Apply a structural document change and record it for undo/redo. */
  const commitDoc = useCallback(
    (updater: (previous: TauDocument) => TauDocument) => {
      const previous = docRef.current;
      const next = updater(previous);
      if (next === previous) return;
      historyRef.current.past.push(previous);
      historyRef.current.future = [];
      trimHistory(historyRef.current);
      docRef.current = next;
      setDoc(next);
      setDirty(true);
      syncHistory();
    },
    [syncHistory],
  );

  const undo = useCallback(() => {
    const entry = historyRef.current.past.pop();
    if (!entry) return;
    historyRef.current.future.push(docRef.current);
    trimHistory(historyRef.current);
    docRef.current = entry;
    setDoc(entry);
    setDirty(true);
    syncHistory();
    setNotice({ message: 'Undid last change', tone: 'info' });
  }, [syncHistory]);

  const redo = useCallback(() => {
    const entry = historyRef.current.future.pop();
    if (!entry) return;
    historyRef.current.past.push(docRef.current);
    trimHistory(historyRef.current);
    docRef.current = entry;
    setDoc(entry);
    setDirty(true);
    syncHistory();
    setNotice({ message: 'Redid change', tone: 'info' });
  }, [syncHistory]);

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
      patchCell(id, { source, output: undefined, displays: undefined, status: undefined });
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
    savePreference(STORAGE_KEYS.sidebarCollapsed, sidebarCollapsed);
  }, [sidebarCollapsed]);
  useEffect(() => {
    savePreference(STORAGE_KEYS.sidebarWidth, sidebarWidth);
  }, [sidebarWidth]);
  useEffect(() => {
    savePreference(STORAGE_KEYS.density, density);
  }, [density]);
  useEffect(() => {
    savePreference(STORAGE_KEYS.readingMode, readingMode);
  }, [readingMode]);
  useEffect(() => {
    savePreference(STORAGE_KEYS.collapsedCells, collapsedCells);
  }, [collapsedCells]);
  useEffect(() => {
    savePreference(STORAGE_KEYS.defaultCellLayout, defaultCellLayout);
  }, [defaultCellLayout]);
  useEffect(() => {
    savePreference(STORAGE_KEYS.firstRunHint, firstRunDismissed);
  }, [firstRunDismissed]);

  const toggleCellCollapsed = useCallback((id: string) => {
    setCollapsedCells((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  }, []);

  // Probe the configured executables, debouncing while path fields are edited.
  useEffect(() => {
    if (!IN_TAURI) return;
    const timer = window.setTimeout(() => {
      invoke<ToolStatus>('check_tools', {
        sage: settings.sagePath,
        python: settings.pythonPath,
        macaulay2: settings.macaulay2Path,
        polymake: settings.polymakePath,
        julia: settings.juliaPath,
        z3: settings.z3Path,
        lean: settings.leanPath,
        dafny: settings.dafnyPath,
        verilog: settings.iverilogPath,
        leanProject: settings.leanProject,
        pdflatex: settings.latexPath,
      })
        .then(setTools)
        .catch(() =>
          setTools({
            sage: false,
            python: false,
            macaulay2: false,
            polymake: false,
            oscar: false,
            z3: false,
            lean: false,
            dafny: false,
            verilog: false,
            mathlib: false,
            pdflatex: false,
          }),
        );
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    settings.sagePath,
    settings.pythonPath,
    settings.macaulay2Path,
    settings.polymakePath,
    settings.juliaPath,
    settings.z3Path,
    settings.leanPath,
    settings.dafnyPath,
    settings.iverilogPath,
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

  // Ask before closing the native window with unsaved changes. The autosaved draft
  // remains a fallback, but an explicit choice is clearer than silent recovery.
  useEffect(() => {
    if (!IN_TAURI) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    const currentWindow = getCurrentWindow();
    void currentWindow
      .onCloseRequested(async (event) => {
        if (!dirtyRef.current) return;
        event.preventDefault();
        const close = await askConfirm({
          title: 'Close with unsaved changes?',
          message: 'This notebook has unsaved changes. A draft is kept, but close anyway?',
          confirmLabel: 'Close',
          danger: true,
        });
        if (close) await currentWindow.destroy();
      })
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      })
      .catch(() => {
        // Closing still works; the draft autosave remains the fallback.
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [askConfirm]);

  // Recover a recovery draft asynchronously (IndexedDB first, then localStorage).
  useEffect(() => {
    let cancelled = false;
    void loadDraft().then((draft) => {
      // Do not offer a draft over a notebook the user already edited or opened.
      if (cancelled || !draft || dirtyRef.current) return;
      if (!isFreshNotebook(docRef.current)) return;
      setPendingDraft(draft);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Autosave unsaved edits so a crash or accidental quit does not lose the notebook.
  useEffect(() => {
    if (!dirty) {
      if (wasDirtyRef.current) {
        wasDirtyRef.current = false;
        void clearDraft();
      }
      return;
    }
    wasDirtyRef.current = true;
    const timer = window.setTimeout(() => {
      void saveDraft({
        doc,
        filePath,
        savedAt: Date.now(),
        fileStamp: filePath ? (knownDocumentStamp(filePath) ?? null) : null,
      }).then((stored) => {
        if (stored || draftWarnedRef.current) return;
        draftWarnedRef.current = true;
        setNotice({
          message:
            'Could not keep a recovery draft because workspace storage is full. Save the notebook to disk.',
          tone: 'error',
        });
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [doc, filePath, dirty]);

  // Optional autosave to the notebook file itself (atomic write on the Rust side).
  const handleAutoSaved = useCallback(() => {
    setDirty(false);
    flashSaved();
  }, [flashSaved]);
  const handleAutoSaveError = useCallback((message: string) => {
    setNotice({ message: `Autosave failed: ${message}`, tone: 'error' });
  }, []);
  useAutoSave({
    enabled: autoSave,
    available: IN_TAURI,
    path: filePath,
    dirty,
    busy: docBusy,
    document: doc,
    onSaved: handleAutoSaved,
    onError: handleAutoSaveError,
  });

  const rememberRecent = useCallback((path: string, title: string) => {
    if (!path) return;
    setRecentDocs((current) => {
      const next = addRecentDocument(current, { path, title, openedAt: Date.now() });
      saveRecentDocuments(next);
      return next;
    });
  }, []);

  const forgetRecent = useCallback((path: string) => {
    setRecentDocs((current) => {
      const next = removeRecentDocument(current, path);
      saveRecentDocuments(next);
      return next;
    });
  }, []);

  const markRunSource = useCallback((id: string, source: string) => {
    runSourcesRef.current = { ...runSourcesRef.current, [id]: source };
    setRunSources(runSourcesRef.current);
  }, []);

  const runCell = useCallback(
    async (cell: Cell) => {
      if (!isRunnableCell(cell)) return;
      if (busyRef.current.has(cell.id)) return;
      if (!trustedRef.current) {
        setNotice({
          message: 'This notebook is untrusted. Choose “Trust notebook” before running code.',
          tone: 'error',
        });
        return;
      }
      const session = sessionRef.current;
      const id = cell.id;
      const runId = uid();
      runIdsRef.current.set(id, runId);
      const startedAt = performance.now();
      beginBusy(id);
      patchCell(id, {
        status: 'running',
        output: 'Running locally…',
        displays: undefined,
        elapsedMs: undefined,
        fromPreviousSession: false,
      });
      cardRefs.current.get(id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      setNotice({ message: 'Running cell locally…', tone: 'info' });

      let streaming = true;
      let unlistenStream: (() => void) | undefined;
      try {
        // Do not send a run until any in-progress kernel reset has finished.
        await kernelResetRef.current;
        if (sessionRef.current !== session) return;

        let result: RunResult;
        let contextInfo: {
          label: string;
          verb: string;
          included: number;
          truncated: boolean;
        } | null = null;
        if (IN_TAURI) {
          try {
            unlistenStream = await listen<{ runId: string; stream: string; text: string }>(
              'tau-run-output',
              (event) => {
                if (!streaming || sessionRef.current !== session) return;
                if (event.payload.runId !== runId) return;
                queueStreamOutput(id, event.payload.text);
              },
            );
          } catch {
            // Streaming is best-effort; the final output still arrives.
          }
        }
        if (sessionRef.current !== session) return;
        const runtime = runtimeFor(cell.kind);
        if (!runtime) throw new Error(`Unknown runtime: ${cell.kind}`);
        const commonArgs = {
          executable: settings[runtime.executableSetting],
          timeoutSecs: settings.timeoutSecs,
          runId,
          restricted: settings.restrictedNetwork,
        };

        if (runtime.context === 'script') {
          // One-shot runtimes without a REPL: earlier successful, unchanged
          // cells of the same kind are prepended as context.
          const cells = docRef.current.cells;
          const position = cells.findIndex((entry) => entry.id === cell.id);
          const previous: string[] = [];
          let contextTruncated = false;
          for (const entry of cells.slice(0, Math.max(position, 0))) {
            if (entry.kind !== cell.kind || !entry.source.trim()) continue;
            const usable =
              entry.status === 'ok' && runSourcesRef.current[entry.id] === entry.source;
            if (!usable) {
              contextTruncated = true;
              break;
            }
            previous.push(entry.source);
          }
          const merged = mergeScriptSources(previous, cell.source);
          if (merged.included > 0 || contextTruncated) {
            contextInfo = {
              label: runtime.label,
              verb: cell.kind === 'verilog' ? 'simulated' : 'verified',
              included: merged.included,
              truncated: contextTruncated,
            };
          }
          result = await invoke<RunResult>(runtime.command, {
            ...commonArgs,
            code: merged.code,
          });
          result = {
            ...result,
            stdout: remapScriptOutput(result.stdout, merged.offset),
            stderr: remapScriptOutput(result.stderr, merged.offset),
          };
        } else if (runtime.context === 'lean') {
          // Lean is checked as one file per run: earlier successful cells are
          // hoisted above this cell so imports and definitions are in scope.
          const cells = docRef.current.cells;
          const position = cells.findIndex((entry) => entry.id === cell.id);
          const previous: string[] = [];
          let contextTruncated = false;
          for (const entry of cells.slice(0, Math.max(position, 0))) {
            if (entry.kind !== 'lean' || !entry.source.trim()) continue;
            const usable =
              entry.status === 'ok' && runSourcesRef.current[entry.id] === entry.source;
            if (!usable) {
              contextTruncated = true;
              break;
            }
            previous.push(entry.source);
          }
          const merged = mergeLeanSources(previous, cell.source);
          if (merged.included > 0 || contextTruncated) {
            contextInfo = {
              label: runtime.label,
              verb: 'compiled',
              included: merged.included,
              truncated: contextTruncated,
            };
          }
          result = await invoke<RunResult>(runtime.command, {
            ...commonArgs,
            code: merged.code,
            projectDir: settings.leanProject || null,
            session,
          });
          result = {
            ...result,
            stdout: remapLeanOutput(result.stdout, merged.offset),
            stderr: remapLeanOutput(result.stderr, merged.offset),
          };
        } else {
          result = await invoke<RunResult>(runtime.command, {
            ...commonArgs,
            code: cell.source,
            ...(runtime.session ? { session } : {}),
            ...(runtime.showValues ? { showValues: settings.showValues } : {}),
          });
        }

        // The notebook changed while this cell was running; drop the result
        // instead of writing it into a different document.
        if (sessionRef.current !== session) return;

        const elapsedMs = Math.round(performance.now() - startedAt);
        streaming = false;
        discardStreamOutput(id);
        patchCell(id, {
          output: selectResultOutput(result),
          displays: result.displays?.length ? result.displays : undefined,
          status: result.cancelled ? undefined : result.success ? 'ok' : 'error',
          elapsedMs,
        });
        if (!result.cancelled) {
          markRunSource(id, cell.source);
        }
        setNotice({
          message: result.cancelled
            ? 'Execution cancelled'
            : result.timed_out
              ? `Execution stopped after ${settings.timeoutSecs}s`
              : result.success
                ? contextInfo
                  ? `${contextInfo.label} ${contextInfo.verb} with ${contextInfo.included} earlier ${
                      contextInfo.included === 1 ? 'cell' : 'cells'
                    } as context${contextInfo.truncated ? ' (stopped at an earlier changed cell)' : ''}`
                  : 'Execution completed'
                : 'Execution returned an error',
          tone: result.success ? 'success' : result.cancelled ? 'info' : 'error',
        });
      } catch (error) {
        streaming = false;
        if (sessionRef.current === session) {
          discardStreamOutput(id);
          patchCell(id, {
            output: String(error),
            displays: undefined,
            status: 'error',
            elapsedMs: Math.round(performance.now() - startedAt),
          });
          markRunSource(id, cell.source);
          setNotice({ message: 'Execution failed — check runtime settings', tone: 'error' });
        }
      } finally {
        streaming = false;
        unlistenStream?.();
        if (sessionRef.current === session) {
          discardStreamOutput(id);
          runIdsRef.current.delete(id);
          endBusy(id);
        }
      }
    },
    [
      beginBusy,
      discardStreamOutput,
      endBusy,
      markRunSource,
      patchCell,
      queueStreamOutput,
      settings,
    ],
  );

  const cancelCell = useCallback(async (cell: Cell) => {
    const session = sessionRef.current;
    const runId = runIdsRef.current.get(cell.id);
    if (!runId) return;
    try {
      await invoke('cancel_run', { runId });
      if (sessionRef.current === session) {
        setNotice({ message: 'Stopping cell…', tone: 'info' });
      }
    } catch (error) {
      if (sessionRef.current === session) {
        setNotice({ message: `Could not cancel: ${error}`, tone: 'error' });
      }
    }
  }, []);

  const runSequence = useCallback(
    async (targets: Cell[], message: string) => {
      if (runningAllRef.current || targets.length === 0) return;
      const session = sessionRef.current;
      runningAllRef.current = true;
      runAllCancelledRef.current = false;
      setRunningAll(true);
      setNotice({ message, tone: 'info' });
      try {
        for (const target of targets) {
          if (runAllCancelledRef.current || sessionRef.current !== session) break;
          const current = docRef.current.cells.find((cell) => cell.id === target.id);
          if (current) await runCell(current);
        }
      } finally {
        // A document switch resets these flags itself; a stale loop must not
        // clobber a run-all that started in the new notebook.
        if (sessionRef.current === session) {
          runningAllRef.current = false;
          setRunningAll(false);
        }
      }
    },
    [runCell],
  );

  const runAll = useCallback(() => {
    const targets = docRef.current.cells.filter(isRunnableCell);
    if (targets.length === 0) {
      setNotice({ message: 'Add an executable cell first', tone: 'error' });
      return;
    }
    void runSequence(targets, `Running ${targets.length} cells in order…`);
  }, [runSequence]);

  const runChanged = useCallback(() => {
    const targets = docRef.current.cells.filter(
      (cell) =>
        isRunnableCell(cell) &&
        runSources[cell.id] !== undefined &&
        runSources[cell.id] !== cell.source,
    );
    if (targets.length === 0) {
      setNotice({ message: 'No changed cells to run', tone: 'info' });
      return;
    }
    void runSequence(
      targets,
      `Running ${targets.length} changed ${targets.length === 1 ? 'cell' : 'cells'}…`,
    );
  }, [runSequence, runSources]);

  const runFromHere = useCallback(
    (id: string) => {
      const cells = docRef.current.cells;
      const start = cells.findIndex((cell) => cell.id === id);
      if (start < 0) return;
      const targets = cells.slice(start).filter(isRunnableCell);
      if (targets.length === 0) {
        setNotice({ message: 'No executable cells from here', tone: 'error' });
        return;
      }
      void runSequence(targets, `Running ${targets.length} cells from this point…`);
    },
    [runSequence],
  );

  const runAbove = useCallback(
    (id: string) => {
      const cells = docRef.current.cells;
      const end = cells.findIndex((cell) => cell.id === id);
      if (end < 0) return;
      const targets = cells.slice(0, end).filter(isRunnableCell);
      if (targets.length === 0) {
        setNotice({ message: 'No executable cells above this one', tone: 'error' });
        return;
      }
      void runSequence(targets, `Running ${targets.length} cells above this one…`);
    },
    [runSequence],
  );

  const cancelDocument = useCallback(async () => {
    const runId = docRunIdRef.current;
    if (!runId) return;
    try {
      await invoke('cancel_run', { runId });
      setNotice({ message: 'Stopping compilation…', tone: 'info' });
    } catch (error) {
      setNotice({ message: `Could not cancel: ${error}`, tone: 'error' });
    }
  }, []);

  const stopAll = useCallback(async () => {
    runAllCancelledRef.current = true;
    const running = docRef.current.cells.filter((cell) => busyRef.current.has(cell.id));
    await Promise.all(running.map((cell) => cancelCell(cell)));
    if (docRunIdRef.current) await cancelDocument();
  }, [cancelCell, cancelDocument]);

  const compileCell = useCallback(
    async (cell: Cell) => {
      if (cell.kind !== 'latex' || busyRef.current.has(cell.id)) return;
      if (!trustedRef.current) {
        setNotice({
          message: 'This notebook is untrusted. Choose “Trust notebook” before compiling.',
          tone: 'error',
        });
        return;
      }
      const session = sessionRef.current;
      const id = cell.id;
      const runId = uid();
      runIdsRef.current.set(id, runId);
      beginBusy(id);
      patchCell(id, { status: 'running', output: 'Compiling LaTeX…' });
      setNotice({ message: 'Compiling cell PDF…', tone: 'info' });
      try {
        await kernelResetRef.current;
        if (sessionRef.current !== session) return;
        const result = await invoke<RunResult>('compile_latex', {
          source: wrapLatexDocument(cell.source),
          engine: settings.latexPath,
          timeoutSecs: settings.timeoutSecs,
          restricted: settings.restrictedNetwork,
          runId,
        });
        if (sessionRef.current !== session) return;
        patchCell(id, {
          output: selectResultOutput(result),
          status: result.success ? 'ok' : 'error',
        });
        setPdfPath(result.success && result.pdf_path ? result.pdf_path : '');
        setNotice({
          message: result.cancelled
            ? 'Compilation cancelled'
            : result.success
              ? 'PDF compiled'
              : 'LaTeX compilation failed',
          tone: result.success ? 'success' : result.cancelled ? 'info' : 'error',
        });
      } catch (error) {
        if (sessionRef.current === session) {
          patchCell(id, { output: String(error), status: 'error' });
          setNotice({ message: 'LaTeX compilation failed', tone: 'error' });
        }
      } finally {
        if (sessionRef.current === session) {
          runIdsRef.current.delete(id);
          endBusy(id);
        }
      }
    },
    [
      beginBusy,
      endBusy,
      patchCell,
      settings.latexPath,
      settings.restrictedNetwork,
      settings.timeoutSecs,
    ],
  );

  const compileDocument = useCallback(async () => {
    if (docBusyRef.current) return;
    if (!trustedRef.current) {
      setNotice({
        message: 'This notebook is untrusted. Choose “Trust notebook” before compiling.',
        tone: 'error',
      });
      return;
    }
    const latexCells = doc.cells.filter((cell) => cell.kind === 'latex');
    if (latexCells.length === 0) {
      setNotice({ message: 'Add a LaTeX cell before compiling a PDF', tone: 'error' });
      return;
    }

    const session = sessionRef.current;
    const body = latexCells.map((cell) => cell.source).join('\n\n');
    const targetId = latexCells[0].id;
    const runId = uid();
    docRunIdRef.current = runId;
    docBusyRef.current = true;
    setDocBusy(true);
    patchCell(targetId, { status: 'running', output: 'Compiling document PDF…' });
    setNotice({ message: 'Compiling document PDF…', tone: 'info' });

    try {
      await kernelResetRef.current;
      if (sessionRef.current !== session) return;
      const result = await invoke<RunResult>('compile_latex', {
        source: wrapLatexDocument(body),
        engine: settings.latexPath,
        timeoutSecs: settings.timeoutSecs,
        restricted: settings.restrictedNetwork,
        runId,
      });
      if (sessionRef.current !== session) return;
      patchCell(targetId, {
        output: selectResultOutput(result),
        status: result.cancelled ? undefined : result.success ? 'ok' : 'error',
      });
      setPdfPath(result.success && result.pdf_path ? result.pdf_path : '');
      setNotice({
        message: result.cancelled
          ? 'Compilation cancelled'
          : result.success
            ? 'PDF compiled'
            : 'LaTeX compilation failed',
        tone: result.success ? 'success' : result.cancelled ? 'info' : 'error',
      });
    } catch (error) {
      if (sessionRef.current === session) {
        patchCell(targetId, { output: String(error), status: 'error' });
        setNotice({ message: 'LaTeX compilation failed', tone: 'error' });
      }
    } finally {
      if (sessionRef.current === session) {
        if (docRunIdRef.current === runId) docRunIdRef.current = null;
        docBusyRef.current = false;
        setDocBusy(false);
      }
    }
  }, [
    doc.cells,
    patchCell,
    settings.latexPath,
    settings.restrictedNetwork,
    settings.timeoutSecs,
  ]);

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

  const exportMarkdown = useCallback(async (options: MarkdownExportOptions = {}) => {
    const contents = documentToMarkdown(doc, options);
    const filename = documentFilename(doc.title, 'md');

    if (!IN_TAURI) {
      downloadFile(filename, contents, 'text/markdown');
      setNotice({ message: 'Exported Markdown', tone: 'success' });
      return;
    }

    try {
      const path = await saveDialog({
        title: options.includeMeta
          ? 'Export run log as Markdown'
          : 'Export notebook as Markdown',
        defaultPath: filename,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (!path) return;
      const target = ensureExtension(path, 'md');
      await invoke('write_document', { path: target, contents });
      setNotice({ message: `Exported to ${target}`, tone: 'success' });
    } catch (error) {
      setNotice({ message: `Could not export Markdown: ${error}`, tone: 'error' });
    }
  }, [doc]);

  const printNotebook = useCallback(() => {
    setNotice({ message: 'Opening the print dialog…', tone: 'info' });
    // Let the notice paint before the blocking native print sheet opens.
    window.setTimeout(() => window.print(), 60);
  }, []);

  const markSaved = useCallback(
    (target: string) => {
      setFilePath(target);
      rememberRecent(target, docRef.current.title);
      setDirty(false);
      wasDirtyRef.current = false;
      void clearDraft();
      setPendingDraft(null);
      flashSaved();
      setNotice({ message: `Saved to ${target}`, tone: 'success' });
    },
    [flashSaved, rememberRecent],
  );

  const saveDocumentAs = useCallback(async () => {
    const contents = JSON.stringify(serializeDocument(docRef.current), null, 2);
    const filename = documentFilename(docRef.current.title, 'tau');

    if (!IN_TAURI) {
      downloadFile(filename, contents);
      setDirty(false);
      void clearDraft();
      setPendingDraft(null);
      flashSaved();
      setNotice({ message: 'Notebook downloaded', tone: 'success' });
      return;
    }

    try {
      const path = await saveDialog({
        title: 'Save notebook as',
        defaultPath: filePath || filename,
        filters: [{ name: 'Tau document', extensions: ['tau', 'json'] }],
      });
      if (!path) return;
      const target = ensureExtension(path, 'tau');
      // Save As is an explicit choice of destination, so it may replace it.
      await writeDocumentText(target, contents, { guard: false });
      markSaved(target);
    } catch (error) {
      setNotice({ message: `Could not save notebook: ${error}`, tone: 'error' });
    }
  }, [filePath, flashSaved, markSaved]);

  const saveDocument = useCallback(async () => {
    if (!IN_TAURI || !filePath) {
      await saveDocumentAs();
      return;
    }

    const contents = JSON.stringify(serializeDocument(docRef.current), null, 2);
    try {
      await writeDocumentText(filePath, contents, { guard: true });
      markSaved(filePath);
    } catch (error) {
      if (!isDiskConflict(error)) {
        setNotice({ message: `Could not save notebook: ${error}`, tone: 'error' });
        return;
      }
      const overwrite = await askConfirm({
        title: 'Notebook changed on disk',
        message:
          'Another program changed this notebook after you opened it. Overwrite it with your version?',
        confirmLabel: 'Overwrite',
        danger: true,
      });
      if (!overwrite) return;
      try {
        await writeDocumentText(filePath, contents, { guard: false });
        markSaved(filePath);
      } catch (retryError) {
        setNotice({ message: `Could not save notebook: ${retryError}`, tone: 'error' });
      }
    }
  }, [askConfirm, filePath, markSaved, saveDocumentAs]);

  const restoreDraft = useCallback(() => {
    if (!pendingDraft) return;
    docRef.current = pendingDraft.doc;
    setDoc(pendingDraft.doc);
    setFilePath(pendingDraft.filePath);
    // Restore the file fingerprint captured with the draft so autosave can
    // still detect edits made to the file while the draft was sitting there.
    if (pendingDraft.filePath) {
      restoreDocumentStamp(pendingDraft.filePath, pendingDraft.fileStamp);
    }
    setDirty(true);
    wasDirtyRef.current = true;
    historyRef.current = { past: [], future: [] };
    syncHistory();
    setPendingDraft(null);
    setTrust(
      !pendingDraft.filePath || !pendingDraft.doc.cells.some((cell) => isRunnableCell(cell)),
    );
    setNotice({ message: 'Unsaved draft restored', tone: 'success' });
  }, [pendingDraft, setTrust, syncHistory]);

  const discardDraft = useCallback(() => {
    void clearDraft();
    setPendingDraft(null);
    setNotice({ message: 'Draft discarded', tone: 'info' });
  }, []);

  const resetTransientState = useCallback(() => {
    // Fence asynchronous work from the previous document first. Any run that
    // was in flight captured the old session and will drop its late result.
    sessionRef.current = uid();
    resetStreamBuffers();
    runSourcesRef.current = {};
    setRunSources({});
    busyRef.current.clear();
    docBusyRef.current = false;
    runIdsRef.current.clear();
    runningAllRef.current = false;
    runAllCancelledRef.current = true;
    setBusyCells(new Set());
    setDocBusy(false);
    setRunningAll(false);
    if (IN_TAURI) {
      // New runs await this promise, so a reset cannot kill the next notebook's
      // freshly spawned session. The Rust epoch guard is the second line of
      // defence if a run still races the reset.
      kernelResetRef.current = invoke('reset_kernels').catch(() => {});
    }
    setPdfPath('');
    setCollapsedCells([]);
    void clearDraft();
    setPendingDraft(null);
    historyRef.current = { past: [], future: [] };
    syncHistory();
    setActiveCellId(null);
    focusedCellRef.current = null;
    setDraggingId(null);
    setSearchOpen(false);
    setSearchQuery('');
    setSearchIndex(0);
    setOutlineFilter('');
    setSavedFlash(false);
  }, [resetStreamBuffers, syncHistory]);

  const newDocument = useCallback(async () => {
    if (
      dirty &&
      !(await askConfirm({
        title: 'Discard unsaved changes?',
        message: 'Start a new notebook and discard the current unsaved changes?',
        confirmLabel: 'Discard',
        danger: true,
      }))
    ) {
      return;
    }
    setDoc(createBlankDocument());
    setDirty(false);
    setFilePath('');
    setTrust(true);
    resetTransientState();
    setNotice({ message: 'New notebook created', tone: 'success' });
  }, [askConfirm, dirty, resetTransientState, setTrust]);

  const loadExample = useCallback(async () => {
    if (
      dirty &&
      !(await askConfirm({
        title: 'Discard unsaved changes?',
        message: 'Load the example notebook and discard the current unsaved changes?',
        confirmLabel: 'Discard',
        danger: true,
      }))
    ) {
      return;
    }
    setDoc(cloneExampleDocument());
    setDirty(false);
    setFilePath('');
    setTrust(true);
    resetTransientState();
    setNotice({ message: 'Example notebook loaded', tone: 'info' });
  }, [askConfirm, dirty, resetTransientState, setTrust]);

  const loadDocument = useCallback((text: string, sourcePath = '') => {
    try {
      const parsed = parseDocument(text);
      parsed.cells = parsed.cells.map((cell) =>
        cell.output ? { ...cell, fromPreviousSession: true } : cell,
      );
      setDoc(parsed);
      setDirty(false);
      setFilePath(sourcePath);
      setTrust(!sourcePath || !parsed.cells.some((cell) => isRunnableCell(cell)));
      rememberRecent(sourcePath, parsed.title);
      resetTransientState();
      const missing: string[] = [];
      if (parsed.cells.some((cell) => cell.kind === 'sage') && !tools.sage) missing.push('SageMath');
      if (parsed.cells.some((cell) => cell.kind === 'python') && !tools.python) missing.push('Python');
      if (parsed.cells.some((cell) => cell.kind === 'macaulay2') && !tools.macaulay2)
        missing.push('Macaulay2');
      if (parsed.cells.some((cell) => cell.kind === 'polymake') && !tools.polymake)
        missing.push('Polymake');
      if (parsed.cells.some((cell) => cell.kind === 'oscar') && !tools.oscar)
        missing.push('Oscar');
      if (parsed.cells.some((cell) => cell.kind === 'z3') && !tools.z3) missing.push('Z3');
      if (parsed.cells.some((cell) => cell.kind === 'lean') && !tools.lean) missing.push('Lean');
      if (parsed.cells.some((cell) => cell.kind === 'dafny') && !tools.dafny)
        missing.push('Dafny');
      if (parsed.cells.some((cell) => cell.kind === 'verilog') && !tools.verilog)
        missing.push('Verilog');
      if (parsed.cells.some((cell) => cell.kind === 'latex') && !tools.pdflatex)
        missing.push('LaTeX');
      setNotice(
        missing.length > 0
          ? {
              message: `Notebook opened, but ${missing.join(', ')} ${
                missing.length === 1 ? 'is' : 'are'
              } not detected — set paths in Settings`,
              tone: 'info',
            }
          : { message: 'Notebook opened', tone: 'success' },
      );
    } catch (error) {
      setNotice({
        message: `Could not open file: ${(error as Error).message}`,
        tone: 'error',
      });
    }
  }, [rememberRecent, resetTransientState, setTrust, tools]);

  const openRecent = useCallback(
    async (entry: RecentDocument) => {
      if (
        dirty &&
        !(await askConfirm({
          title: 'Discard unsaved changes?',
          message: 'Open a recent notebook and discard the current unsaved changes?',
          confirmLabel: 'Discard',
          danger: true,
        }))
      ) {
        return;
      }
      try {
        const text = await readDocumentText(entry.path);
        loadDocument(text, entry.path);
      } catch (error) {
        forgetRecent(entry.path);
        setNotice({
          message: `Could not open “${entry.title}” — removed it from recent notebooks. ${error}`,
          tone: 'error',
        });
      }
    },
    [askConfirm, dirty, forgetRecent, loadDocument],
  );

  const openDocument = useCallback(async () => {
    if (
      dirty &&
      !(await askConfirm({
        title: 'Discard unsaved changes?',
        message: 'Open another notebook and discard the current unsaved changes?',
        confirmLabel: 'Discard',
        danger: true,
      }))
    ) {
      return;
    }
    if (!IN_TAURI) {
      fileInputRef.current?.click();
      return;
    }

    try {
      const selection = await openDialog({
        title: 'Open notebook',
        multiple: false,
        filters: [{ name: 'Tau document', extensions: ['tau', 'json'] }],
      });
      if (!selection || Array.isArray(selection)) return;
      const text = await readDocumentText(selection);
      loadDocument(text, selection);
    } catch (error) {
      setNotice({ message: `Could not open file: ${error}`, tone: 'error' });
    }
  }, [askConfirm, dirty, loadDocument]);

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

  const copyText = useCallback(async (text: string, successMessage = 'Copied') => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ message: successMessage, tone: 'success' });
    } catch {
      setNotice({ message: 'Could not copy to clipboard', tone: 'error' });
    }
  }, []);

  /** Insert a new cell (Text by default) at `index`, or at the end. */
  const addCell = useCallback(
    (kind: CellKind = 'text', index: number | null = null) => {
      const cell = createCell(kind);
      if (defaultCellLayout !== 'auto') cell.layout = defaultCellLayout;
      commitDoc((previous) => {
        const cells = [...previous.cells];
        const position =
          index === null ? cells.length : Math.min(Math.max(index, 0), cells.length);
        cells.splice(position, 0, cell);
        return { ...previous, cells };
      });
      window.requestAnimationFrame(() => editorsRef.current.get(cell.id)?.focus());
    },
    [commitDoc, defaultCellLayout],
  );

  const applyTemplate = useCallback(
    (template: StarterTemplate) => {
      const existing =
        docRef.current.cells.length === 1 && !docRef.current.cells[0].source.trim()
          ? docRef.current.cells[0]
          : null;
      const cell = existing ?? createCell(template.kind);
      commitDoc((previous) => {
        if (existing) {
          return {
            ...previous,
            cells: previous.cells.map((entry) =>
              entry.id === existing.id
                ? {
                    ...entry,
                    kind: template.kind,
                    source: template.source,
                    output: undefined,
                    displays: undefined,
                    status: undefined,
                    elapsedMs: undefined,
                  }
                : entry,
            ),
          };
        }
        return { ...previous, cells: [...previous.cells, { ...cell, source: template.source }] };
      });
      window.requestAnimationFrame(() => editorsRef.current.get(cell.id)?.focus());
    },
    [commitDoc],
  );

  const deleteCell = useCallback(
    (id: string) => {
      if (docRef.current.cells.length <= 1) return;
      commitDoc((previous) => ({
        ...previous,
        cells: previous.cells.filter((cell) => cell.id !== id),
      }));
      if (focusedCellRef.current === id) focusedCellRef.current = null;
      pushToast({
        message: 'Cell deleted',
        tone: 'info',
        actionLabel: 'Undo',
        onAction: undo,
      });
    },
    [commitDoc, pushToast, undo],
  );

  const changeCellKind = useCallback(
    (id: string, kind: CellKind) => {
      commitDoc((previous) => ({
        ...previous,
        cells: previous.cells.map((cell) =>
          cell.id === id
            ? {
                ...cell,
                kind,
                output: undefined,
                displays: undefined,
                status: undefined,
                elapsedMs: undefined,
              }
            : cell,
        ),
      }));
      pushToast({
        message: `Cell converted to ${CELL_LABELS[kind]}`,
        tone: 'info',
        actionLabel: 'Undo',
        onAction: undo,
      });
    },
    [commitDoc, pushToast, undo],
  );

  const duplicateCell = useCallback(
    (id: string) => {
      commitDoc((previous) => {
        const index = previous.cells.findIndex((cell) => cell.id === id);
        if (index < 0) return previous;
        const source = previous.cells[index];
        const copy: Cell = {
          id: uid(),
          kind: source.kind,
          source: source.source,
          ...(source.layout ? { layout: source.layout } : {}),
        };
        const cells = [...previous.cells];
        cells.splice(index + 1, 0, copy);
        return { ...previous, cells };
      });
    },
    [commitDoc],
  );

  const clearCellOutput = useCallback(
    (id: string) => {
      commitDoc((previous) => ({
        ...previous,
        cells: previous.cells.map((cell) =>
          cell.id === id
            ? {
                ...cell,
                output: undefined,
                displays: undefined,
                status: undefined,
                elapsedMs: undefined,
              }
            : cell,
        ),
      }));
      pushToast({
        message: 'Output cleared',
        tone: 'info',
        actionLabel: 'Undo',
        onAction: undo,
      });
    },
    [commitDoc, pushToast, undo],
  );

  const moveCellTo = useCallback(
    (sourceId: string, targetId: string, position: 'before' | 'after') => {
      if (sourceId === targetId) return;
      commitDoc((previous) => {
        const from = previous.cells.findIndex((cell) => cell.id === sourceId);
        if (from < 0) return previous;
        const cells = [...previous.cells];
        const [moved] = cells.splice(from, 1);
        const target = cells.findIndex((cell) => cell.id === targetId);
        if (target < 0) return previous;
        cells.splice(position === 'after' ? target + 1 : target, 0, moved);
        return { ...previous, cells };
      });
    },
    [commitDoc],
  );

  const moveCellBy = useCallback(
    (id: string, direction: -1 | 1) => {
      commitDoc((previous) => {
        const index = previous.cells.findIndex((cell) => cell.id === id);
        const target = index + direction;
        if (index < 0 || target < 0 || target >= previous.cells.length) return previous;
        const cells = [...previous.cells];
        [cells[index], cells[target]] = [cells[target], cells[index]];
        return { ...previous, cells };
      });
      window.requestAnimationFrame(() => editorsRef.current.get(id)?.focus());
    },
    [commitDoc],
  );

  const insertCellAt = useCallback(
    (id: string, where: 'above' | 'below') => {
      const index = docRef.current.cells.findIndex((cell) => cell.id === id);
      if (index < 0) return;
      addCell('text', where === 'above' ? index : index + 1);
    },
    [addCell],
  );

  const setCellLayout = useCallback(
    (id: string, layout: CellLayout) => {
      commitDoc((previous) => ({
        ...previous,
        cells: previous.cells.map((cell) =>
          cell.id === id ? { ...cell, layout } : cell,
        ),
      }));
    },
    [commitDoc],
  );

  const focusSibling = useCallback((direction: -1 | 1) => {
    const id = focusedCellRef.current;
    if (!id) return;
    const cells = docRef.current.cells;
    const index = cells.findIndex((cell) => cell.id === id);
    const target = cells[index + direction];
    if (!target) return;
    const node = editorsRef.current.get(target.id);
    if (node) {
      node.focus();
      node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, []);

  const restartSession = useCallback(async () => {
    if (!IN_TAURI) {
      setNotice({ message: 'Code sessions are only available in the desktop app', tone: 'info' });
      return;
    }
    try {
      sessionRef.current = uid();
      const reset = invoke('reset_kernels');
      // Runs await this promise, so none can spawn a kernel mid-restart.
      kernelResetRef.current = reset.catch(() => {});
      await reset;
      setNotice({ message: 'Code session restarted', tone: 'info' });
    } catch (error) {
      setNotice({ message: `Could not restart the code session: ${error}`, tone: 'error' });
    }
  }, []);

  const restartRuntime = useCallback(async (runtime: string, label: string) => {
    if (!IN_TAURI) {
      setNotice({ message: 'Code sessions are only available in the desktop app', tone: 'info' });
      return;
    }
    const session = sessionRef.current;
    try {
      await invoke('reset_runtime', { session, runtime });
      if (sessionRef.current !== session) return;
      const ids = new Set(
        docRef.current.cells
          .filter((cell) => SESSION_RUNTIMES[cell.kind]?.runtime === runtime)
          .map((cell) => cell.id),
      );
      const nextSources = { ...runSourcesRef.current };
      for (const id of ids) delete nextSources[id];
      runSourcesRef.current = nextSources;
      setRunSources(nextSources);
      // Status is transient, so this does not mark the notebook dirty.
      setDoc((current) => ({
        ...current,
        cells: current.cells.map((cell) =>
          ids.has(cell.id) ? { ...cell, status: undefined } : cell,
        ),
      }));
      setNotice({ message: `${label} session restarted`, tone: 'info' });
    } catch (error) {
      setNotice({ message: `Could not restart ${label}: ${error}`, tone: 'error' });
    }
  }, []);

  // Stable callbacks keep memoized cells from re-rendering while output streams.
  const handleRunCell = useCallback((cell: Cell) => void runCell(cell), [runCell]);
  const handleCancelCell = useCallback((cell: Cell) => void cancelCell(cell), [cancelCell]);
  const handleCompileCell = useCallback((cell: Cell) => void compileCell(cell), [compileCell]);
  const handleDropOn = useCallback(
    (targetId: string, position: 'before' | 'after') => {
      if (draggingId) moveCellTo(draggingId, targetId, position);
      setDraggingId(null);
    },
    [draggingId, moveCellTo],
  );
  const handleDragEnd = useCallback(() => setDraggingId(null), []);
  const handleCopyText = useCallback(
    (text: string, message?: string) => void copyText(text, message),
    [copyText],
  );
  const handleFocusCell = useCallback((id: string) => {
    focusedCellRef.current = id;
    setActiveCellId(id);
  }, []);

  const recheckTools = useCallback(async () => {
    if (!IN_TAURI) return;
    try {
      const status = await invoke<ToolStatus>('check_tools', {
        sage: settings.sagePath,
        python: settings.pythonPath,
        macaulay2: settings.macaulay2Path,
        polymake: settings.polymakePath,
        julia: settings.juliaPath,
        z3: settings.z3Path,
        lean: settings.leanPath,
        dafny: settings.dafnyPath,
        verilog: settings.iverilogPath,
        leanProject: settings.leanProject,
        pdflatex: settings.latexPath,
      });
      setTools(status);
    } catch {
      // The status row keeps its previous value.
    }
  }, [settings]);

  const searchMatches = useMemo<SearchMatch[]>(
    () => (searchOpen ? buildSearchMatches(doc, searchQuery) : []),
    [doc, searchOpen, searchQuery],
  );

  useEffect(() => {
    setSearchIndex(0);
  }, [searchQuery]);

  const goToMatch = useCallback(
    (match: SearchMatch | undefined) => {
      if (!match) return;
      cardRefs.current.get(match.cellId)?.scrollIntoView({
        block: 'center',
        behavior: 'smooth',
      });
      setActiveCellId(match.cellId);
      if (match.field === 'source') {
        const editor = editorsRef.current.get(match.cellId);
        if (editor) {
          editor.focus();
          editor.setSelectionRange(
            match.index,
            match.index + Math.max(searchQuery.trim().length, 1),
          );
        }
      }
      setSearchFlashId(match.cellId);
      window.setTimeout(() => setSearchFlashId(null), 1600);
    },
    [searchQuery],
  );

  const stepSearch = useCallback(
    (direction: -1 | 1) => {
      if (searchMatches.length === 0) return;
      const next = (searchIndex + direction + searchMatches.length) % searchMatches.length;
      setSearchIndex(next);
      goToMatch(searchMatches[next]);
    },
    [goToMatch, searchIndex, searchMatches],
  );

  const selectSearchMatch = useCallback(
    (index: number) => {
      if (!searchMatches[index]) return;
      setSearchIndex(index);
      goToMatch(searchMatches[index]);
    },
    [goToMatch, searchMatches],
  );

  const startSidebarResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (sidebarCollapsed) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    const onMove = (moveEvent: PointerEvent) => {
      setSidebarWidth(Math.min(360, Math.max(160, startWidth + moveEvent.clientX - startX)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (commandOpen) {
          setCommandOpen(false);
          return;
        }
        if (searchOpen) {
          setSearchOpen(false);
          return;
        }
        if (showSettings) {
          setShowSettings(false);
          return;
        }
        if (showShortcuts) {
          setShowShortcuts(false);
          return;
        }
      }

      const target = event.target as HTMLElement | null;
      const typing =
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLInputElement ||
        target?.isContentEditable === true;

      if (
        event.key === 'Enter' &&
        event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !typing
      ) {
        const id = focusedCellRef.current ?? activeCellId;
        const cell = id ? docRef.current.cells.find((entry) => entry.id === id) : undefined;
        if (cell && (isRunnableCell(cell) || cell.kind === 'latex')) {
          event.preventDefault();
          if (cell.kind === 'latex') void compileCell(cell);
          else void runCell(cell);
          return;
        }
      }

      if (event.key === '?' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setShowShortcuts((open) => !open);
        return;
      }
      if (!event.metaKey && !event.ctrlKey) return;

      if (event.key === '/') {
        event.preventDefault();
        setShowShortcuts((open) => !open);
      } else if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen((open) => !open);
      } else if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setSearchOpen(true);
        setSearchFocusToken((token) => token + 1);
      } else if (event.key.toLowerCase() === 'g' && searchOpen) {
        event.preventDefault();
        stepSearch(event.shiftKey ? -1 : 1);
      } else if (event.key.toLowerCase() === 'p') {
        event.preventDefault();
        printNotebook();
      } else if (event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (event.shiftKey) void saveDocumentAs();
        else void saveDocument();
      } else if (event.key.toLowerCase() === 'o') {
        event.preventDefault();
        void openDocument();
      } else if (event.key.toLowerCase() === 'z' && !typing) {
        event.preventDefault();
        if (event.shiftKey) {
          redo();
        } else {
          undo();
        }
      } else if (event.key.toLowerCase() === 'd' && event.shiftKey) {
        const id = focusedCellRef.current;
        if (id) {
          event.preventDefault();
          duplicateCell(id);
        }
      } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        const id = focusedCellRef.current;
        if (id) {
          event.preventDefault();
          moveCellBy(id, event.key === 'ArrowUp' ? -1 : 1);
        }
      } else if (event.altKey && (event.key.toLowerCase() === 'j' || event.key.toLowerCase() === 'k')) {
        event.preventDefault();
        focusSibling(event.key.toLowerCase() === 'j' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeCellId,
    commandOpen,
    compileCell,
    duplicateCell,
    focusSibling,
    moveCellBy,
    openDocument,
    printNotebook,
    redo,
    runCell,
    saveDocument,
    saveDocumentAs,
    searchOpen,
    showSettings,
    showShortcuts,
    stepSearch,
    undo,
  ]);

  const runtimes = [
    ...RUNTIMES.map((runtime) => ({
      label: runtime.label,
      available: tools[runtime.tool],
      tab: runtime.kind as SettingsTab,
    })),
    { label: 'LaTeX', available: tools.pdflatex, tab: 'latex' as SettingsTab },
  ];
  const sessionRuntimes = useMemo(() => {
    const present = new Map<string, string>();
    for (const cell of doc.cells) {
      const entry = SESSION_RUNTIMES[cell.kind];
      if (entry) present.set(entry.runtime, entry.label);
    }
    return [...present.entries()];
  }, [doc.cells]);
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  const hasLatex = doc.cells.some((cell) => cell.kind === 'latex');
  const runnableCount = doc.cells.filter(isRunnableCell).length;
  const readyRuntimes = runtimes.filter((runtime) => runtime.available).length;
  const outlineCells = useMemo(
    () =>
      doc.cells
        .map((cell, index) => ({ cell, index }))
        .filter(({ cell }) => {
          const needle = outlineFilter.trim().toLowerCase();
          if (!needle) return true;
          return `${cell.source} ${CELL_LABELS[cell.kind]}`.toLowerCase().includes(needle);
        }),
    [doc.cells, outlineFilter],
  );
  const noticeTone = notice.tone;
  const freshNotebook = isFreshNotebook(doc);
  const changedIds = useMemo(
    () => changedCellIds(doc.cells, runSources),
    [doc.cells, runSources],
  );
  const staleIds = useMemo(
    () => new Set(staleCellIds(doc.cells, runSources)),
    [doc.cells, runSources],
  );
  const hasCodeCells = useMemo(
    () => doc.cells.some((cell) => SESSION_RUNTIMES[cell.kind] !== undefined),
    [doc.cells],
  );
  const failedCell = useMemo(
    () => doc.cells.find((cell) => cell.status === 'error' && !busyCells.has(cell.id)),
    [doc.cells, busyCells],
  );

  // Building the palette's full action list (including one entry per cell) is
  // only worth doing while the palette is open.
  const commands: CommandAction[] = commandOpen
    ? [
    {
      id: 'add-cell',
      label: 'Add cell',
      group: 'Notebook',
      keywords: 'new insert',
      icon: <Plus size={13} />,
      run: () =>
        addCell(
          'text',
          activeCellId
            ? doc.cells.findIndex((cell) => cell.id === activeCellId) + 1
            : null,
        ),
    },
    {
      id: 'run-all',
      label: runningAll ? 'Stop all cells' : 'Run all cells',
      group: 'Notebook',
      keywords: 'execute',
      icon: runningAll ? <Square size={13} /> : <Play size={13} />,
      run: () => void (runningAll ? stopAll() : runAll()),
    },
    {
      id: 'run-from-here',
      label: 'Run from here',
      group: 'Notebook',
      keywords: 'execute below cell and below',
      icon: <Play size={13} />,
      run: () => activeCellId && runFromHere(activeCellId),
    },
    {
      id: 'run-above',
      label: 'Run above',
      group: 'Notebook',
      keywords: 'execute previous cells',
      icon: <Play size={13} />,
      run: () => activeCellId && runAbove(activeCellId),
    },
    {
      id: 'toggle-cell-layout',
      label: 'Toggle cell layout',
      group: 'View',
      keywords: 'stack side by side columns output position',
      icon: <Rows3 size={13} />,
      run: () => {
        if (!activeCellId) return;
        const cell = doc.cells.find((entry) => entry.id === activeCellId);
        if (!cell) return;
        const current =
          cell.layout ?? (defaultCellLayout === 'auto' ? 'stacked' : defaultCellLayout);
        setCellLayout(activeCellId, current === 'stacked' ? 'side-by-side' : 'stacked');
      },
    },
    {
      id: 'restart-session',
      label: 'Restart code session',
      group: 'Notebook',
      keywords: 'kernel memory python sage julia oscar z3 reset clear',
      icon: <RotateCcw size={13} />,
      run: () => void restartSession(),
    },
    ...sessionRuntimes.map(([runtime, label]) => ({
      id: `restart-${runtime}`,
      label: `Restart ${label} session`,
      group: 'Notebook',
      keywords: 'kernel memory reset clear',
      icon: <RotateCcw size={13} />,
      run: () => void restartRuntime(runtime, label),
    })),
    {
      id: 'toggle-autosave',
      label: autoSave ? 'Disable autosave' : 'Enable autosave',
      group: 'Document',
      keywords: 'automatic save file persist',
      icon: <Download size={13} />,
      run: () => {
        const next = !autoSave;
        setAutoSave(next);
        savePreference(STORAGE_KEYS.autoSave, next);
        setNotice({
          message: next ? 'Autosave enabled' : 'Autosave disabled',
          tone: 'info',
        });
      },
    },
    {
      id: 'copy-diagnostics',
      label: 'Copy diagnostics',
      group: 'Help',
      keywords: 'debug report support version paths runtime',
      icon: <ClipboardCopy size={13} />,
      run: () => {
        const runtime = (label: string, ready: boolean, path: string, version?: string) =>
          `${label}: ${ready ? 'ready' : 'missing'}${version ? ` (${version})` : ''} · ${
            path || 'PATH'
          }`;
        const text = [
          'Tau diagnostics',
          `Version: ${APP_VERSION}`,
          `Desktop app: ${IN_TAURI ? 'yes' : 'no'}`,
          `Platform: ${navigator.userAgent}`,
          `Document: ${filePath || 'untitled'}`,
          runtime('SageMath', tools.sage, settings.sagePath, tools.versions?.sage),
          runtime('Python', tools.python, settings.pythonPath, tools.versions?.python),
          runtime('Macaulay2', tools.macaulay2, settings.macaulay2Path, tools.versions?.macaulay2),
          runtime('Polymake', tools.polymake, settings.polymakePath, tools.versions?.polymake),
          runtime('Oscar', tools.oscar, settings.juliaPath, tools.versions?.oscar),
          runtime('Z3', tools.z3, settings.z3Path, tools.versions?.z3),
          runtime('Lean', tools.lean, settings.leanPath, tools.versions?.lean),
          runtime('Dafny', tools.dafny, settings.dafnyPath, tools.versions?.dafny),
          runtime('Verilog', tools.verilog, settings.iverilogPath, tools.versions?.verilog),
          runtime('LaTeX', tools.pdflatex, settings.latexPath, tools.versions?.pdflatex),
          `Mathlib project: ${tools.mathlib ? 'detected' : 'not detected'}`,
          `Last notice: ${notice.message}`,
        ].join('\n');
        void copyText(text, 'Diagnostics copied');
      },
    },
    ...(changedIds.length > 0
      ? [
          {
            id: 'run-changed',
            label: `Run ${changedIds.length} changed ${changedIds.length === 1 ? 'cell' : 'cells'}`,
            group: 'Notebook',
            keywords: 'stale rerun edited',
            icon: <Play size={13} />,
            run: runChanged,
          },
        ]
      : []),
    {
      id: 'find',
      label: 'Find in notebook',
      group: 'Notebook',
      hint: '⌘F',
      icon: <Search size={13} />,
      run: () => {
        setSearchOpen(true);
        setSearchFocusToken((token) => token + 1);
      },
    },
    {
      id: 'shortcuts',
      label: 'Keyboard shortcuts',
      group: 'Help',
      hint: '?',
      icon: <Keyboard size={13} />,
      run: () => setShowShortcuts(true),
    },
    {
      id: 'save',
      label: 'Save notebook',
      group: 'Document',
      hint: '⌘S',
      icon: <Download size={13} />,
      run: () => void saveDocument(),
    },
    {
      id: 'save-as',
      label: 'Save notebook as…',
      group: 'Document',
      hint: '⇧⌘S',
      keywords: 'copy duplicate destination',
      icon: <FileDown size={13} />,
      run: () => void saveDocumentAs(),
    },
    {
      id: 'open',
      label: 'Open notebook',
      group: 'Document',
      hint: '⌘O',
      icon: <FileUp size={13} />,
      run: () => void openDocument(),
    },
    {
      id: 'new',
      label: 'New notebook',
      group: 'Document',
      icon: <FilePlus2 size={13} />,
      run: () => void newDocument(),
    },
    {
      id: 'example',
      label: 'Load example notebook',
      group: 'Document',
      keywords: 'demo sample welcome',
      icon: <BookOpen size={13} />,
      run: () => void loadExample(),
    },
    {
      id: 'copy-markdown',
      label: 'Copy notebook as Markdown',
      group: 'Document',
      keywords: 'export clipboard',
      icon: <ClipboardCopy size={13} />,
      run: () =>
        void copyText(documentToMarkdown(doc), 'Notebook copied as Markdown'),
    },
    {
      id: 'export-markdown',
      label: 'Export notebook as Markdown',
      group: 'Document',
      keywords: 'save md file download',
      icon: <FileDown size={13} />,
      run: () => void exportMarkdown(),
    },
    {
      id: 'export-run-log',
      label: 'Export run log as Markdown',
      group: 'Document',
      keywords: 'md output status elapsed report',
      icon: <FileDown size={13} />,
      run: () => void exportMarkdown({ includeMeta: true }),
    },
    {
      id: 'print',
      label: 'Print / Save as PDF',
      group: 'Document',
      hint: '⌘P',
      keywords: 'paper pdf',
      icon: <Printer size={13} />,
      run: printNotebook,
    },
    ...(hasLatex
      ? [
          {
            id: 'export-tex',
            label: 'Export LaTeX source',
            group: 'Document',
            icon: <Download size={13} />,
            run: () => void exportTex(),
          },
          {
            id: 'compile-pdf',
            label: 'Compile PDF',
            group: 'Document',
            icon: <FileDown size={13} />,
            run: () => void compileDocument(),
          },
        ]
      : []),
    ...(pdfPath
      ? [
          {
            id: 'open-pdf',
            label: 'Open PDF',
            group: 'Document',
            icon: <ExternalLink size={13} />,
            run: () => void openPdf(),
          },
        ]
      : []),
    {
      id: 'theme',
      label: `Switch to ${nextTheme} mode`,
      group: 'View',
      icon: nextTheme === 'dark' ? <Moon size={13} /> : <Sun size={13} />,
      run: () => setTheme(nextTheme),
    },
    {
      id: 'reading',
      label: readingMode ? 'Exit reading mode' : 'Enter reading mode',
      group: 'View',
      icon: <BookOpen size={13} />,
      run: () => setReadingMode((value) => !value),
    },
    {
      id: 'density',
      label: density === 'compact' ? 'Use comfortable spacing' : 'Use compact spacing',
      group: 'View',
      icon: <Rows3 size={13} />,
      run: () => setDensity((value) => (value === 'compact' ? 'comfortable' : 'compact')),
    },
    {
      id: 'sidebar',
      label: sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar',
      group: 'View',
      icon: sidebarCollapsed ? <PanelLeftOpen size={13} /> : <PanelLeftClose size={13} />,
      run: () => setSidebarCollapsed((value) => !value),
    },
    {
      id: 'collapse-all',
      label: 'Collapse all cells',
      group: 'View',
      run: () => setCollapsedCells(doc.cells.map((cell) => cell.id)),
    },
    {
      id: 'expand-all',
      label: 'Expand all cells',
      group: 'View',
      run: () => setCollapsedCells([]),
    },
    {
      id: 'settings',
      label: 'Runtime settings',
      group: 'Workspace',
      icon: <Settings2 size={13} />,
      run: () => openSettings(),
    },
    {
      id: 'check-updates',
      label: 'Check for updates',
      group: 'Workspace',
      keywords: 'version upgrade release',
      icon: <RefreshCw size={13} />,
      run: () => void checkForUpdates(),
    },
    ...doc.cells.map((cell, index) => ({
      id: `cell-${cell.id}`,
      label: `Go to cell #${index + 1} · ${CELL_LABELS[cell.kind]}`,
      group: 'Cells',
      keywords: cell.source.slice(0, 80),
      icon: <CellIcon kind={cell.kind} size={13} />,
      run: () => goToCell(cell.id),
    })),
    ]
    : [];

  return (
    <div className="app" data-density={density} data-reading={readingMode ? 'on' : undefined}>
      <aside
        className={`sidebar${sidebarCollapsed ? ' collapsed' : ''}`}
        aria-label="Workspace"
        style={sidebarCollapsed ? undefined : { width: sidebarWidth, flexBasis: sidebarWidth }}
      >
        <div className="sidebar-top">
          <div className="brand">
            <div className="brandmark">τ</div>
            {!sidebarCollapsed && (
              <div className="brand-text">
                <b>Tau</b>
                <small>MATHEMATICAL WORKSPACE</small>
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-only sidebar-collapse"
            onClick={() => setSidebarCollapsed((value) => !value)}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-pressed={sidebarCollapsed}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>
        </div>

        <button
          type="button"
          className="add-cell-trigger"
          onClick={() => addCell()}
          title="Add a text cell"
        >
          <Plus size={15} /> {!sidebarCollapsed && 'Add cell'}
        </button>

        <section className="side-section">
          {!sidebarCollapsed && <span className="side-label">RUNTIMES</span>}
          <div className="runtime-list" aria-label="Local runtimes">
            {runtimes.map(({ label, available, tab }) => (
              <button
                key={label}
                type="button"
                className={`runtime-row ${available ? 'on' : ''}`}
                title={`${label} ${available ? 'detected' : 'not detected'} · open settings`}
                onClick={() => openSettings(tab)}
              >
                <i className={available ? 'dot green' : 'dot'} />
                {!sidebarCollapsed && (
                  <>
                    <span>{label}</span>
                    <small>{available ? 'ready' : 'missing'}</small>
                  </>
                )}
              </button>
            ))}
          </div>
        </section>

        {!sidebarCollapsed && (
          <section className="side-section">
            <span className="side-label">OUTLINE</span>
            <div className="outline-filter">
              <Search size={11} />
              <input
                value={outlineFilter}
                onChange={(event) => setOutlineFilter(event.target.value)}
                placeholder="Filter cells…"
                aria-label="Filter outline"
                spellCheck={false}
              />
            </div>
            <div className="outline-list">
              {outlineCells.map(({ cell, index }) => {
                const mark = cellRunMark(cell, runSources[cell.id], busyCells.has(cell.id));
                return (
                  <button
                    key={cell.id}
                    type="button"
                    className={`outline-entry kind-${cell.kind}${activeCellId === cell.id ? ' active' : ''}`}
                    title={cell.source.split('\n')[0]}
                    onClick={() => goToCell(cell.id)}
                  >
                    <span className={`kind-icon ${cell.kind}`}>
                      <CellIcon kind={cell.kind} size={12} />
                    </span>
                    <span className="outline-label">
                      {cell.source.trim().split('\n')[0] || CELL_LABELS[cell.kind]}
                    </span>
                    {mark !== 'idle' && (
                      <i className={`outline-state ${mark}`} title={runMarkLabel(mark)} />
                    )}
                    <small>#{index + 1}</small>
                  </button>
                );
              })}
              {outlineCells.length === 0 && (
                <p className="outline-empty">No cells match “{outlineFilter}”.</p>
              )}
            </div>
          </section>
        )}

        <section className="side-section">
          {!sidebarCollapsed && <span className="side-label">VIEW</span>}
          <div className="side-actions">
            <button
              type="button"
              onClick={() => setReadingMode((value) => !value)}
              title="Toggle reading mode"
              aria-pressed={readingMode}
            >
              <BookOpen size={14} />
              {!sidebarCollapsed && (
                <span>{readingMode ? 'Exit reading mode' : 'Reading mode'}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() =>
                setDensity((value) => (value === 'compact' ? 'comfortable' : 'compact'))
              }
              title="Toggle cell spacing"
              aria-pressed={density === 'comfortable'}
            >
              <Rows3 size={14} />
              {!sidebarCollapsed && (
                <span>{density === 'compact' ? 'Comfortable spacing' : 'Compact spacing'}</span>
              )}
            </button>
          </div>
        </section>

        <section className="side-section">
          {!sidebarCollapsed && <span className="side-label">WORKSPACE</span>}
          <div className="side-actions">
            <button type="button" onClick={() => void newDocument()} title="New notebook">
              <FilePlus2 size={14} />
              {!sidebarCollapsed && <span>New notebook</span>}
            </button>
            <button
              type="button"
              onClick={() => setTheme(nextTheme)}
              title={`Switch to ${nextTheme} mode`}
            >
              {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
              {!sidebarCollapsed && <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>}
            </button>
            <button type="button" onClick={() => openSettings()} title="Runtime settings">
              <Settings2 size={14} />
              {!sidebarCollapsed && <span>Runtime settings</span>}
            </button>
            <button
              type="button"
              onClick={() => void checkForUpdates()}
              title="Check for updates"
            >
              <RefreshCw size={14} />
              {!sidebarCollapsed && <span>Check for updates</span>}
            </button>
          </div>
        </section>

        <div className="side-spacer" />

        {!sidebarCollapsed && (
          <>
            <button
              type="button"
              className="shortcut-hint shortcut-trigger"
              onClick={() => setShowShortcuts(true)}
              title="Show all keyboard shortcuts"
            >
              <kbd>⌘K</kbd> commands · <kbd>⌘F</kbd> find
              <br />
              <kbd>⌘S</kbd> save · <kbd>⌘O</kbd> open
              <br />
              <kbd>⇧↵</kbd> run or compile
              <br />
              <kbd>⌘Z</kbd> undo · <kbd>⇧⌘Z</kbd> redo
              <br />
              <kbd>⌥⌘↑↓</kbd> move cell
              <br />
              <kbd>⌥⌘J/K</kbd> next / previous cell
              <br />
              Drag <b>⠿</b> to reorder cells
              <br />
              <kbd>?</kbd> all shortcuts
            </button>
            <span className="side-version">TAU {APP_VERSION} · LOCAL-FIRST</span>
            <div
              className="sidebar-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sidebar"
              onPointerDown={startSidebarResize}
            />
          </>
        )}
      </aside>

      <div className="app-main">
        <input
          ref={fileInputRef}
          type="file"
          accept=".tau,.json"
          onChange={handleFilePicked}
          hidden
        />

        {!trusted && (
          <div className="draft-banner trust-banner" role="alert">
            <span>
              This notebook was opened from a file. Its code runs with your permissions.
            </span>
            <div className="draft-actions">
              <button type="button" className="run" onClick={() => setTrust(true)}>
                Trust notebook
              </button>
            </div>
          </div>
        )}

        {pendingDraft && (
          <div className="draft-banner" role="status">
            <span>
              Unsaved draft · {pendingDraft.doc.cells.length} cells ·{' '}
              {new Date(pendingDraft.savedAt).toLocaleString()}
            </span>
            <div className="draft-actions">
              <button type="button" className="ghost" onClick={discardDraft}>
                Discard
              </button>
              <button type="button" className="run" onClick={restoreDraft}>
                Restore
              </button>
            </div>
          </div>
        )}

        <header className={`topbar${scrolled ? ' scrolled' : ''}`}>
          <div className="document-title">
            <span className="eyebrow">NOTEBOOK</span>
            <input
              value={doc.title}
              onChange={(event) => updateTitle(event.target.value)}
              placeholder="Untitled notebook"
              aria-label="Notebook title"
            />
            <div className="doc-meta">
              <span>
                {doc.cells.length} {doc.cells.length === 1 ? 'cell' : 'cells'}
              </span>
              <span className={`saved ${dirty ? 'dirty' : ''}${savedFlash ? ' flash' : ''}`}>
                {savedFlash
                  ? 'Saved'
                  : dirty
                    ? 'Unsaved changes'
                    : filePath
                      ? baseName(filePath)
                      : 'Local notebook'}
              </span>
              {readingMode && <span className="mode-tag">READING</span>}
            </div>
          </div>

          <div className="top-actions">
            <button
              type="button"
              className="icon-only"
              onClick={() => setCommandOpen(true)}
              title="Command palette (⌘K)"
              aria-label="Command palette"
            >
              <Command size={14} />
            </button>
            <button
              type="button"
              className="icon-only"
              onClick={() => setSearchOpen(true)}
              title="Find in notebook (⌘F)"
              aria-label="Find in notebook"
            >
              <Search size={14} />
            </button>
            <button
              type="button"
              className="icon-only"
              onClick={() => setShowShortcuts(true)}
              title="Keyboard shortcuts (?)"
              aria-label="Keyboard shortcuts"
            >
              <Keyboard size={14} />
            </button>
            <span className="top-divider" />
            <button type="button" onClick={() => void saveDocument()} title="Save notebook (⌘S)">
              <Download size={14} /> <span className="btn-label">Save</span>
            </button>
            <button type="button" onClick={() => void openDocument()} title="Open notebook (⌘O)">
              <FileUp size={14} /> <span className="btn-label">Open</span>
            </button>
            <span className="top-divider" />
            <button
              type="button"
              className="icon-only"
              onClick={undo}
              disabled={historyStats.past === 0}
              title="Undo (⌘Z)"
              aria-label="Undo"
            >
              <Undo2 size={14} />
            </button>
            <button
              type="button"
              className="icon-only"
              onClick={redo}
              disabled={historyStats.future === 0}
              title="Redo (⇧⌘Z)"
              aria-label="Redo"
            >
              <Redo2 size={14} />
            </button>
            <span className="top-divider" />
            <button
              type="button"
              className={runningAll ? 'stop' : 'primary'}
              onClick={() => void (runningAll ? stopAll() : runAll())}
              disabled={docBusy || (!runningAll && runnableCount === 0)}
              title={runningAll ? 'Stop all running cells' : 'Run every executable cell in order'}
            >
              {runningAll ? (
                <Square size={12} fill="currentColor" />
              ) : (
                <Play size={12} fill="currentColor" />
              )}
              <span className="btn-label">{runningAll ? 'Stop all' : 'Run all'}</span>
            </button>
            <button type="button" onClick={() => void exportTex()} disabled={!hasLatex}>
              <Download size={14} /> <span className="btn-label">Export .tex</span>
            </button>
            <button
              type="button"
              className={docBusy ? 'stop' : undefined}
              onClick={() => void (docBusy ? cancelDocument() : compileDocument())}
              disabled={!hasLatex && !docBusy}
            >
              {docBusy ? (
                <Square size={14} fill="currentColor" />
              ) : (
                <FileDown size={14} />
              )}
              <span className="btn-label">{docBusy ? 'Stop' : 'Compile PDF'}</span>
            </button>
            {pdfPath && (
              <button type="button" onClick={() => void openPdf()} title={pdfPath}>
                <ExternalLink size={14} /> <span className="btn-label">Open PDF</span>
              </button>
            )}
          </div>
        </header>

        {searchOpen && (
          <NotebookSearch
            query={searchQuery}
            onQueryChange={setSearchQuery}
            matches={searchMatches}
            activeIndex={searchIndex}
            onNext={() => stepSearch(1)}
            onPrevious={() => stepSearch(-1)}
            onSelect={selectSearchMatch}
            onClose={() => setSearchOpen(false)}
            focusToken={searchFocusToken}
          />
        )}

        <main
          className="main notebook"
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 8)}
        >
          {!firstRunDismissed && (
            <div className="first-run-hint" role="note">
              <span>
                <b>⇧↵</b> runs a cell · hold a cell header to reorder · everything stays on this
                machine.
              </span>
              <button
                type="button"
                className="icon-only"
                onClick={() => setFirstRunDismissed(true)}
                title="Dismiss hint"
                aria-label="Dismiss first-run hint"
              >
                <X size={13} />
              </button>
            </div>
          )}
          <div className="cells">
            <h1 className="print-only-title">{doc.title}</h1>
            {freshNotebook && (
              <section className="starter-panel" aria-label="Start a notebook">
                <div className="starter-head">
                  <span className="eyebrow">START WITH</span>
                  <p>A template, a file, or a blank cell.</p>
                </div>
                <div className="starter-grid">
                  {STARTER_TEMPLATES.map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      className="starter-card"
                      onClick={() => applyTemplate(template)}
                    >
                      <span className={`kind-icon ${template.kind}`}>
                        <CellIcon kind={template.kind} size={15} />
                      </span>
                      <span className="starter-text">
                        <b>{template.title}</b>
                        <small>{template.description}</small>
                      </span>
                    </button>
                  ))}
                </div>
                <div className="starter-actions">
                  <button type="button" onClick={() => void openDocument()}>
                    <FileUp size={13} /> Open a .tau file
                  </button>
                  <button type="button" onClick={() => addCell()}>
                    <Plus size={13} /> Add a cell
                  </button>
                  <button type="button" onClick={() => setCommandOpen(true)}>
                    <Command size={13} /> Command palette <kbd>⌘K</kbd>
                  </button>
                  <button type="button" onClick={() => void loadExample()}>
                    <BookOpen size={13} /> Example notebook
                  </button>
                </div>
                <div className="starter-runtimes">
                  <span className="eyebrow">RUNTIMES</span>
                  <div className="starter-runtime-list">
                    {runtimes.map(({ label, available, tab }) => (
                      <button
                        key={label}
                        type="button"
                        className={available ? 'on' : ''}
                        onClick={() => openSettings(tab)}
                        title={
                          available
                            ? `${label} detected`
                            : `${label} not detected · open settings to set a path`
                        }
                      >
                        <i className={available ? 'dot green' : 'dot'} /> {label}
                      </button>
                    ))}
                  </div>
                  <small>
                    Detected automatically. Set custom executable paths in Settings.
                  </small>
                </div>
                {IN_TAURI && recentDocs.length > 0 && (
                  <div className="starter-recents">
                    <span className="eyebrow">RECENT</span>
                    <div className="starter-recent-list">
                      {recentDocs.map((entry) => (
                        <button
                          key={entry.path}
                          type="button"
                          className="starter-recent"
                          title={entry.path}
                          onClick={() => void openRecent(entry)}
                        >
                          <History size={12} />
                          <span>{entry.title}</span>
                          <small>{baseName(entry.path)}</small>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}
            {doc.cells.map((cell, index) => (
              <div
                className={`cell-slot${searchFlashId === cell.id ? ' search-hit' : ''}`}
                key={cell.id}
              >
                <div className="cell-insert">
                  <button
                    type="button"
                    onClick={() => addCell('text', index)}
                    title="Insert a cell here"
                    aria-label={`Insert a cell before cell ${index + 1}`}
                  >
                    <Plus size={12} />
                  </button>
                </div>
                <CellCard
                  cell={cell}
                  index={index}
                  total={doc.cells.length}
                  busy={busyCells.has(cell.id)}
                  runMark={cellRunMark(cell, runSources[cell.id], busyCells.has(cell.id))}
                  stale={staleIds.has(cell.id)}
                  dragging={draggingId === cell.id}
                  active={activeCellId === cell.id}
                  readingMode={readingMode}
                  trusted={trusted}
                  collapsed={collapsedCells.includes(cell.id)}
                  canRunFromHere={doc.cells.slice(index).some(isRunnableCell)}
                  canRunAbove={doc.cells.slice(0, index).some(isRunnableCell)}
                  onSourceChange={updateSource}
                  onRun={handleRunCell}
                  onCancel={handleCancelCell}
                  onCompile={handleCompileCell}
                  onRunFromHere={runFromHere}
                  onRunAbove={runAbove}
                  onOpenSettings={openSettings}
                  onToggleCollapsed={toggleCellCollapsed}
                  onDelete={deleteCell}
                  onDragStart={setDraggingId}
                  onDragEnd={handleDragEnd}
                  onDropOn={handleDropOn}
                  onMoveBy={moveCellBy}
                  onMoveTo={moveCellTo}
                  onInsertAt={insertCellAt}
                  onChangeLayout={setCellLayout}
                  onDuplicate={duplicateCell}
                  onChangeKind={changeCellKind}
                  onClearOutput={clearCellOutput}
                  onCopyText={handleCopyText}
                  onFocusCell={handleFocusCell}
                  registerEditor={registerEditor}
                  registerCard={registerCard}
                />
              </div>
            ))}
            <button
              type="button"
              className="add-cell-end"
              onClick={() => addCell()}
              title="Add a cell at the end"
            >
              <Plus size={14} /> Add cell
            </button>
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
            <span className="status-meta">
              {changedIds.length > 0 && busyCells.size === 0 && (
                <button
                  type="button"
                  className="changed-count"
                  onClick={runChanged}
                  title="Run cells edited since their last run"
                >
                  <i className="dot amber" /> {changedIds.length} changed
                </button>
              )}
              {failedCell && busyCells.size === 0 && (
                <button
                  type="button"
                  className="changed-count failed-count"
                  onClick={() => goToCell(failedCell.id)}
                  title="Jump to the first failed cell"
                >
                  <i className="dot red" /> Failed
                </button>
              )}
              {busyCells.size > 0 ? (
                <button
                  type="button"
                  className="running-count"
                  onClick={() => {
                    const first = doc.cells.find((cell) => busyCells.has(cell.id));
                    if (first) goToCell(first.id);
                  }}
                  title="Jump to a running cell"
                >
                  <Loader2 size={10} className="spin" /> Running {busyCells.size}…
                </button>
              ) : (
                <span>
                  {readyRuntimes}/{runtimes.length} runtimes ready
                </span>
              )}
              {hasCodeCells && (
                <button
                  type="button"
                  className="session-chip"
                  onClick={() => void restartSession()}
                  title="Restart every code session for this notebook to clear all definitions and state."
                >
                  <RotateCcw size={10} /> Restart session
                </button>
              )}
              {autoSave && (
                <span
                  className="autosave-chip"
                  title={
                    filePath
                      ? 'Changes are written to the notebook file automatically'
                      : 'Autosave starts after the notebook has been saved once'
                  }
                >
                  <i className="dot green" /> Autosave
                </span>
              )}
              <span>TAU {APP_VERSION} · OFFLINE-FIRST</span>
            </span>
          </div>
        </main>
      </div>

      {showSettings && (
        <SettingsModal
          settings={settings}
          tools={tools}
          initialTab={settingsTab}
          onChange={(patch) => setSettings((previous) => ({ ...previous, ...patch }))}
          onReset={() => {
            setSettings({ ...DEFAULT_SETTINGS });
            setNotice({ message: 'Runtime settings reset', tone: 'info' });
          }}
          onRecheck={recheckTools}
          defaultCellLayout={defaultCellLayout}
          onDefaultCellLayoutChange={setDefaultCellLayout}
          onClose={() => setShowSettings(false)}
        />
      )}

      {commandOpen && (
        <CommandPalette actions={commands} onClose={() => setCommandOpen(false)} />
      )}

      {showShortcuts && <ShortcutCheatSheet onClose={() => setShowShortcuts(false)} />}

      {confirmState && (
        <ConfirmModal
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          cancelLabel={confirmState.cancelLabel}
          danger={confirmState.danger}
          onConfirm={() => resolveConfirm(true)}
          onCancel={() => resolveConfirm(false)}
        />
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
