export type CellKind = 'text' | 'markdown' | 'latex' | 'sage' | 'python' | 'lean';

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
  lean: boolean;
  mathlib: boolean;
  pdflatex: boolean;
}

export interface RuntimeSettings {
  sagePath: string;
  pythonPath: string;
  leanPath: string;
  latexPath: string;
  leanProject: string;
  timeoutSecs: number;
}

export type NoticeTone = 'info' | 'success' | 'error';

export interface Notice {
  message: string;
  tone: NoticeTone;
}
