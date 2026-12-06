import type { Cell, CellKind, TauDocument } from '../types';

const FENCE_LANGUAGE: Partial<Record<CellKind, string>> = {
  sage: 'python',
  python: 'python',
  lean: 'lean',
  latex: 'latex',
};

export interface MarkdownExportOptions {
  /** Include the saved output of each cell (default true). */
  includeOutputs?: boolean;
  /** Add a status/elapsed line before each executable cell. */
  includeMeta?: boolean;
}

function formatElapsed(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

/** Render one cell as portable Markdown: prose as-is, code fenced, output appended. */
export function cellToMarkdown(cell: Cell, options: MarkdownExportOptions = {}): string {
  const { includeOutputs = true, includeMeta = false } = options;
  const source = cell.source.trim();
  const parts: string[] = [];

  if (includeMeta && (cell.kind === 'sage' || cell.kind === 'python' || cell.kind === 'lean')) {
    const status = cell.status === 'ok' ? 'last run ok' : cell.status === 'error' ? 'last run failed' : 'not run';
    const elapsed = cell.elapsedMs !== undefined ? ` · ${formatElapsed(cell.elapsedMs)}` : '';
    parts.push(`> ${cell.kind === 'sage' ? 'SageMath' : cell.kind === 'python' ? 'Python' : 'Lean 4'} · ${status}${elapsed}`);
  }

  if (cell.kind === 'markdown' || cell.kind === 'text') {
    if (source) parts.push(source);
  } else {
    const language = FENCE_LANGUAGE[cell.kind] ?? '';
    parts.push(`\`\`\`${language}\n${source}\n\`\`\``);
  }

  const output = includeOutputs ? cell.output?.trim() : undefined;
  if (output) parts.push(`\`\`\`output\n${output}\n\`\`\``);

  return parts.join('\n\n');
}

/** Render the whole notebook as a single Markdown document. */
export function documentToMarkdown(doc: TauDocument, options: MarkdownExportOptions = {}): string {
  const body = doc.cells
    .map((cell) => cellToMarkdown(cell, options))
    .filter(Boolean)
    .join('\n\n');
  return `# ${doc.title}\n\n${body}\n`;
}
