import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
} from 'react';
import type { TauDocument } from '../types';

/** Streamed output chunk emitted by the backend for one run. */
export interface RunOutputEvent {
  runId: string;
  stream: string;
  text: string;
}

export interface StreamOutput {
  /** Per-run handlers, fed by the single global `tau-run-output` listener. */
  handlers: MutableRefObject<Map<string, (payload: RunOutputEvent) => void>>;
  /** Buffer a chunk; the document is updated at most once per animation frame. */
  queue: (cellId: string, chunk: string) => void;
  /** Drop buffered output for a cell; the final result is authoritative. */
  discard: (cellId: string) => void;
  /** Drop everything (a new document replaced the current one). */
  reset: () => void;
}

/** Cap on accumulated streamed output, matching the saved-output limit. */
const STREAM_OUTPUT_LIMIT = 2_000_000;
const FLUSH_MS = 60;

/**
 * Batch streamed runtime output into short animation frames instead of
 * updating the document once per line, so a chatty cell cannot stall typing.
 * Chunks are collected as arrays so a large chunk never causes a string copy
 * per event.
 */
export function useStreamOutput(
  docRef: MutableRefObject<TauDocument>,
  setDoc: Dispatch<SetStateAction<TauDocument>>,
): StreamOutput {
  const buffersRef = useRef(new Map<string, string[]>());
  const handlersRef = useRef(new Map<string, (payload: RunOutputEvent) => void>());
  const flushRef = useRef<number | null>(null);

  const flush = useCallback(() => {
    flushRef.current = null;
    const buffers = buffersRef.current;
    if (buffers.size === 0) return;
    buffersRef.current = new Map();
    setDoc((previous) => {
      let changed = false;
      const cells = previous.cells.map((cell) => {
        const chunks = buffers.get(cell.id);
        if (!chunks || chunks.length === 0) return cell;
        changed = true;
        const current = cell.output === 'Running locally…' ? '' : (cell.output ?? '');
        return { ...cell, output: `${current}${chunks.join('')}`.slice(-STREAM_OUTPUT_LIMIT) };
      });
      if (!changed) return previous;
      const next = { ...previous, cells };
      docRef.current = next;
      return next;
    });
  }, [docRef, setDoc]);

  const queue = useCallback(
    (cellId: string, chunk: string) => {
      if (!chunk) return;
      const buffers = buffersRef.current;
      const existing = buffers.get(cellId);
      if (existing) existing.push(chunk);
      else buffers.set(cellId, [chunk]);
      if (flushRef.current === null) {
        flushRef.current = window.setTimeout(flush, FLUSH_MS);
      }
    },
    [flush],
  );

  const discard = useCallback((cellId: string) => {
    buffersRef.current.delete(cellId);
  }, []);

  const reset = useCallback(() => {
    buffersRef.current.clear();
    if (flushRef.current !== null) {
      window.clearTimeout(flushRef.current);
      flushRef.current = null;
    }
  }, []);

  useEffect(() => reset, [reset]);

  return { handlers: handlersRef, queue, discard, reset };
}
