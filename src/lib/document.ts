import { STORAGE_KEYS } from './storageKeys';
import type { Cell, CellKind, RuntimeSettings, TauDocument } from '../types';

export const CELL_KINDS: readonly CellKind[] = [
  'text',
  'markdown',
  'latex',
  'sage',
  'python',
  'macaulay2',
  'polymake',
  'oscar',
  'z3',
  'lean',
];

export const CELL_LABELS: Record<CellKind, string> = {
  text: 'Text',
  markdown: 'Markdown',
  latex: 'LaTeX',
  sage: 'SageMath',
  python: 'Python',
  macaulay2: 'Macaulay2',
  polymake: 'Polymake',
  oscar: 'Oscar',
  z3: 'Z3',
  lean: 'Lean 4',
};

const CELL_EDITOR_LABELS: Record<CellKind, string> = {
  text: 'Plain text',
  markdown: 'Markdown',
  latex: 'LaTeX',
  sage: 'SageMath · Python',
  python: 'Python 3',
  macaulay2: 'Macaulay2',
  polymake: 'Polymake',
  oscar: 'Oscar · Julia',
  z3: 'Z3 · SMT-LIB2',
  lean: 'Lean 4',
};

const DEFAULT_SOURCES: Record<CellKind, string> = {
  text: 'Plain notes. Markdown and math are not rendered in a text cell.',
  markdown: '## Section\n\nWrite your notes here. Inline math such as $e^{i\\pi} + 1 = 0$ renders in the preview.',
  latex: '\\[ a^2 + b^2 = c^2 \\]',
  sage: 'print(2 + 2)',
  python: 'from fractions import Fraction\n\nprint(Fraction(1, 2) + Fraction(1, 3))',
  macaulay2: 'R = QQ[x,y]\nI = ideal(x^2 - y, y^3)\n<< "Ideal: " << I << endl',
  polymake: 'use application "polytope";\n$c = cube(3);\nprint $c->FACETS;',
  oscar: 'using Oscar\nR, (x, y) = polynomial_ring(QQ, ["x", "y"])\nf = x^2 - y\ng = x * y\nprintln("gcd = ", gcd(f, g))',
  z3: '(declare-const x Int)\n(declare-const y Int)\n(assert (= (+ x y) 10))\n(assert (> x y))\n(check-sat)\n(get-model)',
  lean: 'example (n : Nat) : n + 0 = n := rfl',
};

export const DEFAULT_SETTINGS: RuntimeSettings = {
  sagePath: 'sage',
  pythonPath: 'python3',
  macaulay2Path: 'M2',
  polymakePath: 'polymake',
  juliaPath: 'julia',
  z3Path: 'z3',
  leanPath: 'lean',
  latexPath: 'pdflatex',
  leanProject: '',
  timeoutSecs: 120,
  restrictedNetwork: false,
  showValues: false,
};

const SETTINGS_KEY = STORAGE_KEYS.runtimeSettings;
const MAX_TIMEOUT_SECS = 3_600;

/** Bounds that keep a malformed or hostile `.tau` file from exhausting memory. */
export const MAX_DOCUMENT_CELLS = 5_000;
export const MAX_CELL_SOURCE_CHARS = 2_000_000;
export const MAX_CELL_OUTPUT_CHARS = 2_000_000;
export const MAX_DOCUMENT_TITLE_CHARS = 500;
/** Saved rich displays per cell are bounded like text output. */
export const MAX_CELL_DISPLAYS = 32;
/** MIME type for a Sage three.js scene sent as data instead of an HTML page. */
export const SCENE_DISPLAY_MIME = 'application/vnd.tau.scene3d+json';
const DISPLAY_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'text/latex',
  'text/html',
  SCENE_DISPLAY_MIME,
]);

let idCounter = 0;

export function uid(): string {
  idCounter += 1;
  return `c${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function isCellKind(value: unknown): value is CellKind {
  return typeof value === 'string' && (CELL_KINDS as readonly string[]).includes(value);
}

export function cellEditorLabel(kind: CellKind): string {
  return CELL_EDITOR_LABELS[kind];
}

export function createCell(kind: CellKind): Cell {
  return { id: uid(), kind, source: DEFAULT_SOURCES[kind] };
}

export const DEFAULT_TITLE = 'Untitled mathematical research';

export function createBlankDocument(): TauDocument {
  return {
    format: 'tau',
    version: 1,
    title: DEFAULT_TITLE,
    cells: [{ id: uid(), kind: 'markdown', source: '' }],
  };
}

/** True when nothing has been written yet, so the starter panel is useful. */
export function isFreshNotebook(doc: TauDocument): boolean {
  return (
    doc.cells.length > 0 &&
    doc.cells.every((cell) => !cell.source.trim() && !cell.output && !cell.displays?.length)
  );
}

export const EXAMPLE_DOCUMENT: TauDocument = {
  format: 'tau',
  version: 1,
  title: DEFAULT_TITLE,
  cells: [
    {
      id: 'c1',
      kind: 'markdown',
      source:
        '# A mathematical workspace\n\nA single document for mathematical exposition, computation, and formal verification. Each cell runs locally on your machine.',
    },
    {
      id: 'c2',
      kind: 'latex',
      source:
        'Let $M$ be a matroid on ground set $E$. Its rank function satisfies\n\n\\[ r(A) \\leq |A|, \\qquad A \\subseteq E. \\]',
    },
    {
      id: 'c3',
      kind: 'sage',
      source:
        'M = matroids.Uniform(2, 4)\nprint("Matroid:", M)\nprint("Bases:", M.bases())\nprint("Rank:", M.rank())',
    },
    {
      id: 'c4',
      kind: 'python',
      source:
        'from fractions import Fraction\n\nvalues = [Fraction(1, k) for k in range(1, 5)]\nprint("Sum:", sum(values))',
    },
    {
      id: 'c5',
      kind: 'lean',
      source: 'example (n : Nat) : n + 0 = n := rfl',
    },
  ],
};

/** A deep-enough copy of the example notebook, safe to edit and save over. */
export function cloneExampleDocument(): TauDocument {
  return {
    ...EXAMPLE_DOCUMENT,
    cells: EXAMPLE_DOCUMENT.cells.map((cell) => ({ ...cell })),
  };
}

function normalizeTimeout(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_SETTINGS.timeoutSecs;
  }
  return Math.min(MAX_TIMEOUT_SECS, Math.max(1, Math.round(value)));
}

/** Parse a `.tau` file, repairing recoverable problems and rejecting foreign files. */
export function parseDocument(text: string): TauDocument {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('File is not valid JSON.');
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('File is not a Tau document.');
  }

  const record = raw as Record<string, unknown>;
  if (record.format !== 'tau') {
    throw new Error('File is not a Tau document.');
  }
  if (record.version !== undefined && record.version !== 1) {
    throw new Error(`Unsupported Tau version: ${String(record.version)}.`);
  }

  const rawCells = Array.isArray(record.cells) ? record.cells : [];
  if (rawCells.length > MAX_DOCUMENT_CELLS) {
    throw new Error(
      `This notebook has ${rawCells.length} cells, which exceeds the ${MAX_DOCUMENT_CELLS} cell limit.`,
    );
  }
  const seen = new Set<string>();
  const cells: Cell[] = rawCells.map((value, index) => {
    const cell = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    let id = typeof cell.id === 'string' && cell.id.trim() ? cell.id.trim() : uid();
    while (seen.has(id)) id = uid();
    seen.add(id);

    const source = typeof cell.source === 'string' ? cell.source : '';
    if (source.length > MAX_CELL_SOURCE_CHARS) {
      throw new Error(
        `Cell ${index + 1} is too large (${source.length} characters; the limit is ${MAX_CELL_SOURCE_CHARS}).`,
      );
    }
    const output = typeof cell.output === 'string' ? cell.output : undefined;
    if (output !== undefined && output.length > MAX_CELL_OUTPUT_CHARS) {
      throw new Error(
        `Cell ${index + 1} has too much saved output (${output.length} characters; the limit is ${MAX_CELL_OUTPUT_CHARS}).`,
      );
    }
    const displays: NonNullable<Cell['displays']> = [];
    if (Array.isArray(cell.displays)) {
      let displayChars = 0;
      for (const entry of cell.displays.slice(0, MAX_CELL_DISPLAYS)) {
        if (!entry || typeof entry !== 'object') continue;
        const { mime, data } = entry as Record<string, unknown>;
        if (typeof mime !== 'string' || !DISPLAY_MIMES.has(mime)) continue;
        if (typeof data !== 'string' || !data) continue;
        displayChars += data.length;
        if (displayChars > MAX_CELL_OUTPUT_CHARS) break;
        displays.push({ mime, data });
      }
    }

    return {
      id,
      kind: isCellKind(cell.kind) ? cell.kind : 'markdown',
      source,
      ...(output !== undefined ? { output } : {}),
      ...(displays.length ? { displays } : {}),
      ...(cell.layout === 'stacked' || cell.layout === 'side-by-side'
        ? { layout: cell.layout }
        : {}),
    };
  });

  if (cells.length === 0) {
    cells.push({ id: uid(), kind: 'markdown', source: '' });
  }

  const title =
    typeof record.title === 'string' && record.title.trim()
      ? record.title.slice(0, MAX_DOCUMENT_TITLE_CHARS)
      : DEFAULT_TITLE;

  return {
    format: 'tau',
    version: 1,
    title,
    cells,
  };
}

/** Drop transient execution state before writing a document to disk. */
export function serializeDocument(doc: TauDocument): TauDocument {
  return {
    ...doc,
    cells: doc.cells.map((cell) => {
      const {
        status: _status,
        elapsedMs: _elapsedMs,
        fromPreviousSession: _previous,
        ...persisted
      } = cell;
      return persisted;
    }),
  };
}

export function documentFilename(title: string, extension: string): string {
  const base = title
    .trim()
    .replace(/[^a-z0-9-_]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${base || 'untitled'}.${extension}`;
}

/** Add the expected extension when a save dialog returns a bare filename. */
export function ensureExtension(path: string, extension: string): string {
  const filename = path.split(/[\\/]/).pop() ?? '';
  if (!filename || filename.includes('.')) return path;
  return `${path}.${extension}`;
}

export function loadSettings(): RuntimeSettings {
  try {
    const stored = localStorage.getItem(SETTINGS_KEY);
    if (!stored) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(stored) as Partial<RuntimeSettings>;
    return {
      sagePath:
        typeof parsed.sagePath === 'string' && parsed.sagePath.trim()
          ? parsed.sagePath
          : DEFAULT_SETTINGS.sagePath,
      pythonPath:
        typeof parsed.pythonPath === 'string' && parsed.pythonPath.trim()
          ? parsed.pythonPath
          : DEFAULT_SETTINGS.pythonPath,
      macaulay2Path:
        typeof parsed.macaulay2Path === 'string' && parsed.macaulay2Path.trim()
          ? parsed.macaulay2Path
          : DEFAULT_SETTINGS.macaulay2Path,
      polymakePath:
        typeof parsed.polymakePath === 'string' && parsed.polymakePath.trim()
          ? parsed.polymakePath
          : DEFAULT_SETTINGS.polymakePath,
      juliaPath:
        typeof parsed.juliaPath === 'string' && parsed.juliaPath.trim()
          ? parsed.juliaPath
          : DEFAULT_SETTINGS.juliaPath,
      z3Path:
        typeof parsed.z3Path === 'string' && parsed.z3Path.trim()
          ? parsed.z3Path
          : DEFAULT_SETTINGS.z3Path,
      leanPath:
        typeof parsed.leanPath === 'string' && parsed.leanPath.trim()
          ? parsed.leanPath
          : DEFAULT_SETTINGS.leanPath,
      latexPath:
        typeof parsed.latexPath === 'string' && parsed.latexPath.trim()
          ? parsed.latexPath
          : DEFAULT_SETTINGS.latexPath,
      leanProject: typeof parsed.leanProject === 'string' ? parsed.leanProject : '',
      timeoutSecs: normalizeTimeout(parsed.timeoutSecs),
      restrictedNetwork: parsed.restrictedNetwork === true,
      showValues: parsed.showValues === true,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: RuntimeSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Settings are a convenience; ignore storage failures (private mode, quotas).
  }
}
