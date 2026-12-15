import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useRef,
  useState,
} from 'react';
import { trimHistory } from '../lib/history';
import type { TauDocument } from '../types';

interface HistoryStacks {
  past: TauDocument[];
  future: TauDocument[];
}

export interface NotebookHistory {
  historyStats: { past: number; future: number };
  /** Apply a structural document change and record it for undo/redo. */
  commitDoc: (updater: (previous: TauDocument) => TauDocument) => void;
  undo: () => void;
  redo: () => void;
  /** Drop both stacks (a new document replaced the current one). */
  resetHistory: () => void;
}

/**
 * Undo/redo history for structural notebook edits. Text edits keep the
 * editor's native undo; this covers add/delete/move/kind changes and the like.
 * The stacks live in a ref so mutations stay synchronous with `docRef`, while
 * the entry counts drive the toolbar buttons.
 */
export function useNotebookHistory(
  docRef: MutableRefObject<TauDocument>,
  setDoc: Dispatch<SetStateAction<TauDocument>>,
  setDirty: Dispatch<SetStateAction<boolean>>,
  onNotice: (message: string) => void,
): NotebookHistory {
  const historyRef = useRef<HistoryStacks>({ past: [], future: [] });
  const [historyStats, setHistoryStats] = useState({ past: 0, future: 0 });

  const syncHistory = useCallback(() => {
    setHistoryStats({
      past: historyRef.current.past.length,
      future: historyRef.current.future.length,
    });
  }, []);

  const resetHistory = useCallback(() => {
    historyRef.current = { past: [], future: [] };
    syncHistory();
  }, [syncHistory]);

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
    [docRef, setDirty, setDoc, syncHistory],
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
    onNotice('Undid last change');
  }, [docRef, onNotice, setDirty, setDoc, syncHistory]);

  const redo = useCallback(() => {
    const entry = historyRef.current.future.pop();
    if (!entry) return;
    historyRef.current.past.push(docRef.current);
    trimHistory(historyRef.current);
    docRef.current = entry;
    setDoc(entry);
    setDirty(true);
    syncHistory();
    onNotice('Redid change');
  }, [docRef, onNotice, setDirty, setDoc, syncHistory]);

  return { historyStats, commitDoc, undo, redo, resetHistory };
}
