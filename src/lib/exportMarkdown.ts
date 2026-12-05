import type { Cell, CellKind, TauDocument } from '../types';

const FENCE_LANGUAGE: Partial<Record<CellKind, string>> = {
  sage: 'python',
  python: 'python',
  lean: 'lean',
  latex: 'latex',
};

/** Render one cell as portable Markdown: prose as-is, code fenced, output appended. */
export function cellToMarkdown(cell: Cell): string {
  const source = cell.source.trim();
  const parts: string[] = [];

  if (cell.kind === 'markdown' || cell.kind === 'text') {
    if (source) parts.push(source);
  } else {
    const language = FENCE_LANGUAGE[cell.kind] ?? '';
    parts.push(`\`\`\`${language}\n${source}\n\`\`\``);
  }

  const output = cell.output?.trim();
  if (output) parts.push(`\`\`\`output\n${output}\n\`\`\``);

  return parts.join('\n\n');
}

/** Render the whole notebook as a single Markdown document. */
export function documentToMarkdown(doc: TauDocument): string {
  const body = doc.cells.map(cellToMarkdown).filter(Boolean).join('\n\n');
  return `# ${doc.title}\n\n${body}\n`;
}
