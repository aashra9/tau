export type CellKind =
  | 'text'
  | 'markdown'
  | 'latex'
  | 'sage'
  | 'python'
  | 'macaulay2'
  | 'polymake'
  | 'oscar'
  | 'z3'
  | 'lean'
  | 'dafny'
  | 'verilog';

export type CellStatus = 'ok' | 'error' | 'running';

/** How the source editor and preview are arranged inside a cell. */
export type CellLayout = 'stacked' | 'side-by-side';

/** Rich output produced by a runtime (for example a Sage plot or math). */
export interface Display {
  /** MIME type, such as `image/png` or `text/latex`. */
  mime: string;
  /** Base64 for binary types, plain text for `text/*`. */
  data: string;
}

export interface Cell {
  id: string;
  kind: CellKind;
  source: string;
  output?: string;
  displays?: Display[];
  status?: CellStatus;
  elapsedMs?: number;
  layout?: CellLayout;
  /** Which pane the block shows: source (input) or result (output/preview). */
  view?: 'input' | 'output';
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
  displays?: Display[];
}

export interface ToolStatus {
  sage: boolean;
  python: boolean;
  macaulay2: boolean;
  polymake: boolean;
  oscar: boolean;
  z3: boolean;
  lean: boolean;
  dafny: boolean;
  verilog: boolean;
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
  juliaPath: string;
  z3Path: string;
  leanPath: string;
  dafnyPath: string;
  iverilogPath: string;
  latexPath: string;
  leanProject: string;
  timeoutSecs: number;
  /** macOS: deny network access to code cells (best-effort sandbox). */
  restrictedNetwork: boolean;
  /** Show the value of the last expression in Macaulay2 and Oscar cells. */
  showValues: boolean;
}

export type NoticeTone = 'info' | 'success' | 'error';

export interface Notice {
  message: string;
  tone: NoticeTone;
}
