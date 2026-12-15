import type { TauDocument } from '../types';

/** Maximum number of snapshots kept on each undo/redo stack. */
export const HISTORY_LIMIT = 100;
/** Rough cap on the combined source/output text held by undo snapshots. */
export const HISTORY_BYTE_BUDGET = 32 * 1024 * 1024;

export interface HistoryStacks {
  past: TauDocument[];
  future: TauDocument[];
}

/** Approximate the memory a snapshot holds, without serializing it. */
export function documentSize(doc: TauDocument): number {
  let size = (doc.title?.length ?? 0) + 64;
  for (const cell of doc.cells) {
    size += (cell.source?.length ?? 0) + (cell.output?.length ?? 0) + 64;
    // Rich displays (base64 plots) are often the largest thing a cell holds.
    for (const display of cell.displays ?? []) {
      size += display.data.length + display.mime.length;
    }
  }
  return size;
}

/**
 * Bound both undo stacks by entry count and total approximate size, dropping
 * the oldest entries first. Mutates the stacks in place.
 */
export function trimHistory(history: HistoryStacks): void {
  for (const stack of [history.past, history.future]) {
    while (stack.length > HISTORY_LIMIT) stack.shift();
    let total = 0;
    for (const doc of stack) total += documentSize(doc);
    while (stack.length > 1 && total > HISTORY_BYTE_BUDGET) {
      const oldest = stack.shift();
      if (!oldest) break;
      total -= documentSize(oldest);
    }
  }
}
