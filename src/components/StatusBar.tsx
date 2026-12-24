import { Loader2, RotateCcw } from 'lucide-react';
import { APP_VERSION } from '../lib/version';
import type { Notice } from '../types';

interface StatusBarProps {
  notice: Notice;
  /** Runnable cells edited since their last run. */
  changedCount: number;
  busyCount: number;
  /** First currently running cell, for the jump action. */
  firstBusyCellId?: string;
  failedCellId?: string;
  readyRuntimes: number;
  runtimeCount: number;
  /** Whether any cell keeps a persistent session (restart is useful). */
  hasCodeCells: boolean;
  autoSave: boolean;
  filePath: string;
  runProgress?: { current: number; total: number; label: string } | null;
  onRunChanged: () => void;
  onGoToCell: (id: string) => void;
  onRestartSession: () => void;
}

/** The bottom row: last notice, run state, session and autosave chips. */
export function StatusBar({
  notice,
  changedCount,
  busyCount,
  firstBusyCellId,
  failedCellId,
  readyRuntimes,
  runtimeCount,
  hasCodeCells,
  autoSave,
  filePath,
  runProgress,
  onRunChanged,
  onGoToCell,
  onRestartSession,
}: StatusBarProps) {
  const tone = notice.tone;
  return (
    <div className="statusbar">
      <span className={`notice ${tone}`} role="status" aria-live="polite" title={notice.message}>
        <i className={tone === 'error' ? 'dot red' : tone === 'success' ? 'dot green' : 'dot'} />
        <span className="notice-text">{notice.message}</span>
      </span>
      <span className="status-meta">
        {changedCount > 0 && busyCount === 0 && (
          <button
            type="button"
            className="changed-count"
            onClick={onRunChanged}
            title="Run cells edited since their last run"
          >
            <i className="dot amber" /> {changedCount} changed
          </button>
        )}
        {failedCellId && busyCount === 0 && (
          <button
            type="button"
            className="changed-count failed-count"
            onClick={() => onGoToCell(failedCellId)}
            title="Jump to the first failed cell"
          >
            <i className="dot red" /> Failed
          </button>
        )}
        {busyCount > 0 ? (
          <button
            type="button"
            className="running-count"
            onClick={() => firstBusyCellId && onGoToCell(firstBusyCellId)}
            title="Jump to a running cell"
          >
            <Loader2 size={10} className="spin" />{' '}
            {runProgress
              ? `Running ${runProgress.current} of ${runProgress.total} · ${runProgress.label}`
              : `Running ${busyCount}…`}
          </button>
        ) : (
          <span>
            {readyRuntimes}/{runtimeCount} runtimes ready
          </span>
        )}
        {hasCodeCells && (
          <button
            type="button"
            className="session-chip"
            onClick={onRestartSession}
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
        <span className="status-brand">TAU {APP_VERSION}</span>
      </span>
    </div>
  );
}
