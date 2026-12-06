export type CellKind =
  | 'text'
  | 'markdown'
  | 'latex'
  | 'sage'
  | 'python'
  | 'macaulay2'
  | 'polymake'
  | 'lean';

export type CellStatus = 'ok' | 'error' | 'running';

/** How the source editor and preview are arranged inside a cell. */
export type CellLayout = 'stacked' | 'side-by-side';

export interface Cell {
  id: string;
  kind: CellKind;
  source: string;
  output?: string;
  status?: CellStatus;
  elapsedMs?: number;
  layout?: CellLayout;
  /** True when an output was restored from disk rather than produced this session. */
  fromPreviousSession?: boolean;
}

export interface TauDocument {
  format: 'tau';
  version: 1;
  title: string;
  cells: Cell[];
}

export interface RunResult {
  stdout: string;
  stderr: string;
  success: boolean;
  timed_out: boolean;
  cancelled?: boolean;
  pdf_path?: string;
}

export interface ToolStatus {
  sage: boolean;
  python: boolean;
  macaulay2: boolean;
  polymake: boolean;
  lean: boolean;
  mathlib: boolean;
  pdflatex: boolean;
  paths?: Record<string, string>;
  versions?: Record<string, string>;
}

export interface RuntimeSettings {
  sagePath: string;
  pythonPath: string;
  macaulay2Path: string;
  polymakePath: string;
  leanPath: string;
  latexPath: string;
  leanProject: string;
  timeoutSecs: number;
  /** macOS: deny network access to code cells (best-effort sandbox). */
  restrictedNetwork: boolean;
}

export type NoticeTone = 'info' | 'success' | 'error';

export interface Notice {
  message: string;
  tone: NoticeTone;
}
