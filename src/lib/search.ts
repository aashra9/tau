import type { TauDocument } from '../types';

export interface SearchMatch {
  cellId: string;
  cellIndex: number;
  field: 'source' | 'output';
  index: number;
  line: number;
  /** A trimmed, windowed line of context around the match. */
  preview: string;
  /** Where the match starts inside `preview`. */
  previewIndex: number;
}

const SEARCH_PREVIEW_LENGTH = 110;

/** A trimmed line of context around a match, windowed when the line is long. */
export function searchPreview(
  text: string,
  index: number,
): { preview: string; previewIndex: number } {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const lineBreak = text.indexOf('\n', index);
  const lineEnd = lineBreak === -1 ? text.length : lineBreak;
  const line = text.slice(lineStart, lineEnd);
  const leading = line.match(/^\s*/)?.[0].length ?? 0;
  const trimmed = line.slice(leading);
  const column = Math.max(0, index - lineStart - leading);

  if (trimmed.length <= SEARCH_PREVIEW_LENGTH) return { preview: trimmed, previewIndex: column };

  const windowStart = Math.max(0, column - 40);
  const slice = trimmed.slice(windowStart, windowStart + SEARCH_PREVIEW_LENGTH);
  const prefix = windowStart > 0 ? '…' : '';
  const suffix = windowStart + SEARCH_PREVIEW_LENGTH < trimmed.length ? '…' : '';
  return {
    preview: `${prefix}${slice}${suffix}`,
    previewIndex: column - windowStart + prefix.length,
  };
}

/** Every source and output match for a query, with line numbers and context. */
export function buildSearchMatches(doc: TauDocument, query: string): SearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const matches: SearchMatch[] = [];
  doc.cells.forEach((cell, cellIndex) => {
    const fields: Array<['source' | 'output', string]> = [
      ['source', cell.source],
      ['output', cell.output ?? ''],
    ];
    for (const [field, text] of fields) {
      const haystack = text.toLowerCase();
      let index = haystack.indexOf(needle);
      let line = 1;
      let scanned = 0;
      while (index !== -1) {
        for (let cursor = scanned; cursor < index; cursor += 1) {
          if (text[cursor] === '\n') line += 1;
        }
        scanned = index;
        matches.push({
          cellId: cell.id,
          cellIndex,
          field,
          index,
          line,
          ...searchPreview(text, index),
        });
        index = haystack.indexOf(needle, index + needle.length);
      }
    }
  });
  return matches;
}
