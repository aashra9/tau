import type { Cell } from '../types';

/** A compact, derived execution state for the cell header and outline. */
export type RunMark = 'idle' | 'running' | 'ok' | 'error' | 'changed';

export function isRunnableCell(cell: Cell): boolean {
  return (
    cell.kind === 'sage' ||
    cell.kind === 'python' ||
    cell.kind === 'macaulay2' ||
    cell.kind === 'polymake' ||
    cell.kind === 'oscar' ||
    cell.kind === 'z3' ||
    cell.kind === 'lean'
  );
}

/**
 * What the user needs to know about a cell right now.
 * `changed` means the source was edited since its last completed run.
 */
export function cellRunMark(
  cell: Cell,
  lastRunSource: string | undefined,
  busy = false,
): RunMark {
  if (!isRunnableCell(cell)) return 'idle';
  if (busy || cell.status === 'running') return 'running';
  if (lastRunSource !== undefined && lastRunSource !== cell.source) return 'changed';
  if (cell.status === 'error') return 'error';
  if (cell.status === 'ok') return 'ok';
  return 'idle';
}

export function runMarkLabel(mark: RunMark): string {
  switch (mark) {
    case 'running':
      return 'Running';
    case 'ok':
      return 'Last run succeeded';
    case 'error':
      return 'Last run failed';
    case 'changed':
      return 'Changed since last run';
    default:
      return '';
  }
}

/** Ids of runnable cells whose source changed since their last completed run. */
export function changedCellIds(
  cells: readonly Cell[],
  runSources: Readonly<Record<string, string>>,
): string[] {
  return cells
    .filter(
      (cell) =>
        isRunnableCell(cell) &&
        runSources[cell.id] !== undefined &&
        runSources[cell.id] !== cell.source,
    )
    .map((cell) => cell.id);
}

/**
 * Cells that ran in a shared context which an earlier cell has since changed.
 * Python and Sage share one session; Macaulay2, Polymake, and Lean each get a
 * separate context built from their own earlier cells. This is deliberately a
 * heuristic (no dependency graph), so it errs on the side of "rerun to be sure".
 */
export function staleCellIds(
  cells: readonly Cell[],
  runSources: Readonly<Record<string, string>>,
): string[] {
  type Group = 'code' | 'macaulay2' | 'polymake' | 'oscar' | 'z3' | 'lean';
  const group = (cell: Cell): Group | null => {
    switch (cell.kind) {
      case 'python':
      case 'sage':
        return 'code';
      case 'macaulay2':
        return 'macaulay2';
      case 'polymake':
        return 'polymake';
      case 'oscar':
        return 'oscar';
      case 'z3':
        return 'z3';
      case 'lean':
        return 'lean';
      default:
        return null;
    }
  };

  const stale: string[] = [];
  const changedEarlier: Record<Group, boolean> = {
    code: false,
    macaulay2: false,
    polymake: false,
    oscar: false,
    z3: false,
    lean: false,
  };

  for (const cell of cells) {
    const cellGroup = group(cell);
    if (!cellGroup) continue;
    const lastRun = runSources[cell.id];
    const ran = lastRun !== undefined;
    const changed = ran && lastRun !== cell.source;

    if (ran && !changed && changedEarlier[cellGroup]) {
      stale.push(cell.id);
    }

    if (changed) changedEarlier[cellGroup] = true;
  }
  return stale;
}
