import type { TauDocument } from '../types';

export interface SearchOptions {
  /** Match case exactly instead of the default case-insensitive search. */
  caseSensitive?: boolean;
  /** Treat the query as a regular expression. */
  regex?: boolean;
}

export interface SearchMatch {
  cellId: string;
  cellIndex: number;
  field: 'source' | 'output';
  index: number;
  /** Length of the matched text. */
  length: number;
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

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The global matcher for a query, or null when the query is blank or an
 * invalid regular expression.
 */
export function searchPattern(query: string, options: SearchOptions = {}): RegExp | null {
  const needle = query.trim();
  if (!needle) return null;
  const source = options.regex ? needle : escapeRegExp(needle);
  try {
    return new RegExp(source, options.caseSensitive ? 'g' : 'gi');
  } catch {
    return null;
  }
}

/** Every source and output match for a query, with line numbers and context. */
export function buildSearchMatches(
  doc: TauDocument,
  query: string,
  options: SearchOptions = {},
): SearchMatch[] {
  const pattern = searchPattern(query, options);
  if (!pattern) return [];

  const matches: SearchMatch[] = [];
  doc.cells.forEach((cell, cellIndex) => {
    const fields: Array<['source' | 'output', string]> = [
      ['source', cell.source],
      ['output', cell.output ?? ''],
    ];
    for (const [field, text] of fields) {
      pattern.lastIndex = 0;
      let match = pattern.exec(text);
      let line = 1;
      let scanned = 0;
      while (match) {
        const index = match.index;
        const length = match[0].length;
        for (let cursor = scanned; cursor < index; cursor += 1) {
          if (text[cursor] === '\n') line += 1;
        }
        scanned = index;
        matches.push({
          cellId: cell.id,
          cellIndex,
          field,
          index,
          length,
          line,
          ...searchPreview(text, index),
        });
        // An empty match (such as `x*`) would otherwise loop forever.
        if (length === 0) pattern.lastIndex += 1;
        match = pattern.exec(text);
      }
    }
  });
  return matches;
}

/** Expand `$1`-style group references for a regex replacement, safely. */
export function expandReplacement(
  replacement: string,
  matchedText: string,
  query: string,
  options: SearchOptions = {},
): string {
  if (!options.regex) return replacement;
  try {
    const single = new RegExp(query.trim(), options.caseSensitive ? '' : 'i');
    return matchedText.replace(single, replacement);
  } catch {
    return replacement;
  }
}

/**
 * Replace every match in one source string. Returns the new text; callers
 * decide whether the change is worth committing.
 */
export function replaceInSource(
  source: string,
  query: string,
  replacement: string,
  options: SearchOptions = {},
): string {
  const pattern = searchPattern(query, options);
  if (!pattern) return source;
  if (options.regex) return source.replace(pattern, replacement);
  // Literal replacement: `$` in the replacement text is not a group reference.
  return source.replace(pattern, () => replacement);
}
