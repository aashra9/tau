import type { Cell, CellKind, TauDocument } from '../types';
import { SCENE_DISPLAY_MIME } from './document';
import { RUNTIMES } from './runtimes';

const FENCE_LANGUAGE: Partial<Record<CellKind, string>> = {
  latex: 'latex',
  ...Object.fromEntries(RUNTIMES.map((runtime) => [runtime.kind, runtime.fence])),
};

const META_LABEL: Partial<Record<CellKind, string>> = Object.fromEntries(
  RUNTIMES.map((runtime) => [runtime.kind, runtime.meta]),
);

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

  const metaLabel = META_LABEL[cell.kind];
  if (includeMeta && metaLabel) {
    const status =
      cell.status === 'ok'
        ? 'last run ok'
        : cell.status === 'error'
          ? 'last run failed'
          : 'not run';
    const elapsed = cell.elapsedMs !== undefined ? ` · ${formatElapsed(cell.elapsedMs)}` : '';
    parts.push(`> ${metaLabel} · ${status}${elapsed}`);
  }

  if (cell.kind === 'markdown' || cell.kind === 'text') {
    if (source) parts.push(source);
  } else {
    const language = FENCE_LANGUAGE[cell.kind] ?? '';
    parts.push(`\`\`\`${language}\n${source}\n\`\`\``);
  }

  const output = includeOutputs ? cell.output?.trim() : undefined;
  if (output) parts.push(`\`\`\`output\n${output}\n\`\`\``);

  if (includeOutputs) {
    for (const display of cell.displays ?? []) {
      if (display.mime === 'text/latex') {
        parts.push(`$$${display.data}$$`);
      } else if (display.mime === 'image/png') {
        parts.push(`![output](data:image/png;base64,${display.data})`);
      } else if (display.mime === 'text/html' || display.mime === SCENE_DISPLAY_MIME) {
        parts.push('*[Interactive 3D output is only available in Tau.]*');
      }
    }
  }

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
