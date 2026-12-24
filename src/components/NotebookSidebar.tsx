import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  History,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  Settings2,
  Sun,
} from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { baseName, CELL_KINDS, CELL_LABELS } from '../lib/document';
import type { RecentDocument } from '../lib/recentDocs';
import { cellRunMark, runMarkLabel } from '../lib/runState';
import type { RuntimeBadge } from '../lib/runtimes';
import type { Theme, ThemePreference } from '../lib/theme';
import type { Cell, CellKind } from '../types';
import { CellIcon } from './CellIcon';
import type { SettingsTab } from './SettingsModal';

/** A cell and its position, precomputed for the outline. */
export interface OutlineEntry {
  cell: Cell;
  index: number;
}

interface NotebookSidebarProps {
  collapsed: boolean;
  width: number;
  onToggleCollapsed: () => void;
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onAddCell: () => void;
  onAddCellOfKind: (kind: CellKind) => void;
  lastCellKind: CellKind;
  runtimes: RuntimeBadge[];
  runtimesCollapsed: boolean;
  onToggleRuntimesCollapsed: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  outlineFilter: string;
  onOutlineFilterChange: (value: string) => void;
  outlineCells: OutlineEntry[];
  activeCellId: string | null;
  runSources: Record<string, string>;
  busyCells: ReadonlySet<string>;
  onGoToCell: (id: string) => void;
  readingMode: boolean;
  onToggleReadingMode: () => void;
  density: 'compact' | 'comfortable';
  onToggleDensity: () => void;
  onNewDocument: () => void;
  recentDocs: RecentDocument[];
  onOpenRecent: (entry: RecentDocument) => void;
  theme: Theme;
  themePreference: ThemePreference;
  nextTheme: ThemePreference;
  onSetTheme: (theme: ThemePreference) => void;
  onCheckForUpdates: () => void;
  onShowShortcuts: () => void;
}

/**
 * The left pane: brand, add-cell, runtime detection, cell outline, view and
 * workspace toggles, shortcut hints, and the resize handle. It collapses to an
 * icon rail.
 */
export function NotebookSidebar({
  collapsed,
  width,
  onToggleCollapsed,
  onResizeStart,
  onAddCell,
  onAddCellOfKind,
  lastCellKind,
  runtimes,
  runtimesCollapsed,
  onToggleRuntimesCollapsed,
  onOpenSettings,
  outlineFilter,
  onOutlineFilterChange,
  outlineCells,
  activeCellId,
  runSources,
  busyCells,
  onGoToCell,
  readingMode,
  onToggleReadingMode,
  density,
  onToggleDensity,
  onNewDocument,
  recentDocs,
  onOpenRecent,
  theme,
  themePreference,
  nextTheme,
  onSetTheme,
  onCheckForUpdates,
  onShowShortcuts,
}: NotebookSidebarProps) {
  const readyRuntimes = runtimes.filter((runtime) => runtime.available).length;
  const [addKindOpen, setAddKindOpen] = useState(false);
  const addKindRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!addKindOpen) return;
    const close = (event: PointerEvent) => {
      if (!addKindRef.current?.contains(event.target as Node)) setAddKindOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAddKindOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [addKindOpen]);
  return (
    <aside
      className={`sidebar${collapsed ? ' collapsed' : ''}`}
      aria-label="Workspace"
      style={collapsed ? undefined : { width, flexBasis: width }}
    >
      <div className="sidebar-top">
        <div className="brand">
          <div className="brandmark">τ</div>
          {!collapsed && (
            <div className="brand-text">
              <b>Tau</b>
              <small>MATHEMATICAL WORKSPACE</small>
            </div>
          )}
        </div>
        <button
          type="button"
          className="icon-only sidebar-collapse"
          onClick={onToggleCollapsed}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-pressed={collapsed}
        >
          {collapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
        </button>
      </div>

      <div className="add-cell-group">
        <button
          type="button"
          className="add-cell-trigger"
          onClick={onAddCell}
          title={`Add a ${CELL_LABELS[lastCellKind].toLowerCase()} cell (⌥⌘N)`}
          aria-label="Add a cell"
        >
          <Plus size={15} /> {!collapsed && 'Add cell'}
        </button>
        {!collapsed && (
          <div className="add-cell-split" ref={addKindRef}>
            <button
              type="button"
              className="add-cell-kind-trigger"
              aria-haspopup="menu"
              aria-expanded={addKindOpen}
              title="Choose a cell type to add"
              aria-label="Choose a cell type to add"
              onClick={() => setAddKindOpen((open) => !open)}
            >
              <ChevronDown size={13} />
            </button>
            {addKindOpen && (
              <div
                className="cell-kind-menu add-cell-kind-menu"
                role="menu"
                aria-label="New cell type"
              >
                {CELL_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAddKindOpen(false);
                      onAddCellOfKind(kind);
                    }}
                  >
                    <span className={`kind-icon ${kind}`}>
                      <CellIcon kind={kind} size={12} />
                    </span>
                    {CELL_LABELS[kind]}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <section className="side-section">
        {!collapsed && (
          <button
            type="button"
            className="side-label side-label-toggle"
            onClick={onToggleRuntimesCollapsed}
            aria-expanded={!runtimesCollapsed}
            title={runtimesCollapsed ? 'Show runtimes' : 'Hide runtimes'}
          >
            <span>RUNTIMES</span>
            <span className="side-label-meta">
              {readyRuntimes}/{runtimes.length} ready
              {runtimesCollapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
            </span>
          </button>
        )}
        {(!collapsed ? !runtimesCollapsed : true) && (
          <div className="runtime-list" role="group" aria-label="Local runtimes">
            {runtimes.map(({ label, available, tab }) => (
              <button
                key={label}
                type="button"
                className={`runtime-row ${available ? 'on' : ''}`}
                title={`${label} ${available ? 'detected' : 'not detected'} · open settings`}
                aria-label={`${label} ${available ? 'detected' : 'not detected'}`}
                onClick={() => onOpenSettings(tab)}
              >
                <i className={available ? 'dot green' : 'dot'} />
                {!collapsed && (
                  <>
                    <span>{label}</span>
                    <small>{available ? 'ready' : 'missing'}</small>
                  </>
                )}
              </button>
            ))}
          </div>
        )}
      </section>

      {!collapsed && recentDocs.length > 0 && (
        <section className="side-section">
          <span className="side-label">RECENT</span>
          <div className="outline-list recent-list">
            {recentDocs.slice(0, 5).map((entry) => (
              <button
                key={entry.path}
                type="button"
                className="outline-entry recent-entry"
                title={entry.path}
                onClick={() => onOpenRecent(entry)}
              >
                <span className="kind-icon text">
                  <History size={12} />
                </span>
                <span className="outline-label">{entry.title}</span>
                <small>{baseName(entry.path)}</small>
              </button>
            ))}
          </div>
        </section>
      )}

      {!collapsed && (
        <section className="side-section">
          <span className="side-label">OUTLINE</span>
          <div className="outline-filter">
            <Search size={11} />
            <input
              value={outlineFilter}
              onChange={(event) => onOutlineFilterChange(event.target.value)}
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
                  onClick={() => onGoToCell(cell.id)}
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
        {!collapsed && <span className="side-label">VIEW</span>}
        <div className="side-actions">
          <button
            type="button"
            onClick={onToggleReadingMode}
            title="Toggle reading mode"
            aria-label="Toggle reading mode"
            aria-pressed={readingMode}
          >
            <BookOpen size={14} />
            {!collapsed && <span>{readingMode ? 'Exit reading mode' : 'Reading mode'}</span>}
          </button>
          <button
            type="button"
            onClick={onToggleDensity}
            title="Toggle cell spacing"
            aria-label="Toggle cell spacing"
            aria-pressed={density === 'comfortable'}
          >
            <Rows3 size={14} />
            {!collapsed && (
              <span>{density === 'compact' ? 'Comfortable spacing' : 'Compact spacing'}</span>
            )}
          </button>
        </div>
      </section>

      <section className="side-section">
        {!collapsed && <span className="side-label">WORKSPACE</span>}
        <div className="side-actions">
          <button
            type="button"
            onClick={onNewDocument}
            title="New notebook"
            aria-label="New notebook"
          >
            <FilePlus2 size={14} />
            {!collapsed && <span>New notebook</span>}
          </button>
          <button
            type="button"
            onClick={() => onSetTheme(nextTheme)}
            title={
              nextTheme === 'system' ? 'Follow the system theme' : `Switch to ${nextTheme} mode`
            }
            aria-label={
              nextTheme === 'system' ? 'Follow the system theme' : `Switch to ${nextTheme} mode`
            }
          >
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            {!collapsed && (
              <span>
                {themePreference === 'system'
                  ? `System theme (${theme})`
                  : theme === 'dark'
                    ? 'Dark mode'
                    : 'Light mode'}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onOpenSettings()}
            title="Runtime settings"
            aria-label="Runtime settings"
          >
            <Settings2 size={14} />
            {!collapsed && <span>Runtime settings</span>}
          </button>
          <button
            type="button"
            onClick={onCheckForUpdates}
            title="Check for updates"
            aria-label="Check for updates"
          >
            <RefreshCw size={14} />
            {!collapsed && <span>Check for updates</span>}
          </button>
        </div>
      </section>

      <div className="side-spacer" />

      {!collapsed && (
        <>
          <button
            type="button"
            className="shortcut-hint shortcut-trigger"
            onClick={onShowShortcuts}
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
          <span className="side-version">Local-first · runs on this Mac</span>
          <div
            className="sidebar-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            onPointerDown={onResizeStart}
          />
        </>
      )}
    </aside>
  );
}
