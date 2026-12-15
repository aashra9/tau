import type { CellKind } from '../types';

/** The slice of a textarea needed to compute an edit. */
export interface EditorState {
  value: string;
  start: number;
  end: number;
}

/** A replacement value plus the selection to restore afterwards. */
export interface EditorEdit {
  value: string;
  start: number;
  end: number;
}

const PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
  '`': '`',
};

function lineStartOf(value: string, index: number): number {
  return value.lastIndexOf('\n', index - 1) + 1;
}

/** Indent or outdent the selected lines, or insert two spaces at the caret. */
export function indentSelection(state: EditorState, outdent = false): EditorEdit | null {
  const { value, start, end } = state;

  if (start === end && !outdent) {
    return {
      value: `${value.slice(0, start)}  ${value.slice(end)}`,
      start: start + 2,
      end: start + 2,
    };
  }

  if (start === end && outdent) {
    const lineStart = lineStartOf(value, start);
    const before = value.slice(lineStart, start);
    const remove = before.endsWith('\t')
      ? 1
      : before.endsWith('  ')
        ? 2
        : before.endsWith(' ')
          ? 1
          : 0;
    if (!remove) return null;
    return {
      value: value.slice(0, start - remove) + value.slice(start),
      start: start - remove,
      end: start - remove,
    };
  }

  const from = lineStartOf(value, start);
  let blockEnd: number;
  if (end > from && value[end - 1] === '\n') {
    blockEnd = end - 1;
  } else {
    const lineEnd = value.indexOf('\n', end);
    blockEnd = lineEnd === -1 ? value.length : lineEnd;
  }

  const lines = value.slice(from, blockEnd).split('\n');

  if (outdent) {
    let removed = 0;
    const next = lines
      .map((line) => {
        const match = line.match(/^( {1,2}|\t)/);
        if (!match) return line;
        removed += match[0].length;
        return line.slice(match[0].length);
      })
      .join('\n');
    if (!removed) return null;
    return {
      value: value.slice(0, from) + next + value.slice(blockEnd),
      start: from,
      end: from + next.length,
    };
  }

  const next = lines.map((line) => `  ${line}`).join('\n');
  return {
    value: value.slice(0, from) + next + value.slice(blockEnd),
    start: from,
    end: from + next.length,
  };
}

/** Pair brackets and quotes, wrap a selection, or step over an existing closer. */
export function handlePairKey(state: EditorState, key: string): EditorEdit | null {
  const { value, start, end } = state;
  const closer = PAIRS[key];

  if (closer) {
    if (start !== end) {
      const selected = value.slice(start, end);
      return {
        value: `${value.slice(0, start)}${key}${selected}${closer}${value.slice(end)}`,
        start: start + 1,
        end: end + 1,
      };
    }
    const previous = value[start - 1] ?? '';
    const next = value[start] ?? '';
    if ((key === '"' || key === "'") && (/[\w]/.test(previous) || /[\w]/.test(next))) {
      return null;
    }
    if (next && !/[\s)\]},;:.]/.test(next) && key !== '`') return null;
    return {
      value: `${value.slice(0, start)}${key}${closer}${value.slice(start)}`,
      start: start + 1,
      end: start + 1,
    };
  }

  if (start === end && value[start] === key) {
    return { value, start: start + 1, end: start + 1 };
  }

  return null;
}

/** Delete both halves of an empty pair with one Backspace. */
export function handleBackspacePair(state: EditorState): EditorEdit | null {
  const { value, start, end } = state;
  if (start !== end || start === 0) return null;
  const previous = value[start - 1];
  if (PAIRS[previous] && PAIRS[previous] === value[start]) {
    return {
      value: value.slice(0, start - 1) + value.slice(start + 1),
      start: start - 1,
      end: start - 1,
    };
  }
  return null;
}

/** Keep indentation on Enter, adding a level after an opener, colon, or Lean block. */
export function handleNewline(state: EditorState, kind: CellKind): EditorEdit | null {
  const { value, start, end } = state;
  if (start !== end) return null;

  const lineStart = lineStartOf(value, start);
  const line = value.slice(lineStart, start);
  const indent = line.match(/^\s*/)?.[0] ?? '';
  const previous = value[start - 1] ?? '';
  const next = value[start] ?? '';

  const matchingCloser = PAIRS[previous];
  if (matchingCloser && next === matchingCloser) {
    const inner = `\n${indent}  `;
    const outer = `\n${indent}`;
    return {
      value: value.slice(0, start) + inner + outer + value.slice(end),
      start: start + inner.length,
      end: start + inner.length,
    };
  }

  const trimmed = line.trimEnd();

  if (kind === 'latex') {
    const begin = line.match(/\\begin\{([^}]+)\}\s*$/);
    if (begin) {
      const env = begin[1];
      const inner = `\n${indent}  `;
      const outer = `\n${indent}\\end{${env}}`;
      return {
        value: value.slice(0, start) + inner + outer + value.slice(end),
        start: start + inner.length,
        end: start + inner.length,
      };
    }
  }

  let extra = '';
  if (/[([{]$/.test(trimmed)) {
    extra = '  ';
  } else if ((kind === 'sage' || kind === 'python' || kind === 'lean') && trimmed.endsWith(':')) {
    extra = '  ';
  } else if (kind === 'lean' && /\b(by|do|then|else)$/.test(trimmed)) {
    extra = '  ';
  }

  const insertion = `\n${indent}${extra}`;
  return {
    value: value.slice(0, start) + insertion + value.slice(end),
    start: start + insertion.length,
    end: start + insertion.length,
  };
}

/** Continue Markdown lists and blockquotes, or exit them on an empty item. */
export function continueMarkdownList(state: EditorState): EditorEdit | null {
  const { value, start, end } = state;
  if (start !== end) return null;

  const lineStart = lineStartOf(value, start);
  const newline = value.indexOf('\n', start);
  const lineEnd = newline === -1 ? value.length : newline;
  const line = value.slice(lineStart, lineEnd);
  const caretInLine = start - lineStart;

  const list = line.match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/);
  if (list) {
    const [, indent, bullet, number, content] = list;
    if (!content.trim()) {
      return {
        value: value.slice(0, lineStart) + value.slice(lineEnd),
        start: lineStart,
        end: lineStart,
      };
    }
    if (caretInLine < list[0].length - content.length) return null;
    const marker = bullet ?? `${Number(number) + 1}.`;
    const insertion = `\n${indent}${marker} `;
    return {
      value: value.slice(0, start) + insertion + value.slice(end),
      start: start + insertion.length,
      end: start + insertion.length,
    };
  }

  const quote = line.match(/^(\s*)>\s?(.*)$/);
  if (quote) {
    const [, indent, content] = quote;
    if (!content.trim()) {
      return {
        value: value.slice(0, lineStart) + value.slice(lineEnd),
        start: lineStart,
        end: lineStart,
      };
    }
    const insertion = `\n${indent}> `;
    return {
      value: value.slice(0, start) + insertion + value.slice(end),
      start: start + insertion.length,
      end: start + insertion.length,
    };
  }

  return null;
}

/** Wrap the selection in a marker, or insert an empty pair at the caret. */
export function wrapInline(state: EditorState, marker: string): EditorEdit {
  const { value, start, end } = state;
  if (start !== end) {
    return {
      value: `${value.slice(0, start)}${marker}${value.slice(start, end)}${marker}${value.slice(end)}`,
      start: start + marker.length,
      end: end + marker.length,
    };
  }
  return {
    value: `${value.slice(0, start)}${marker}${marker}${value.slice(start)}`,
    start: start + marker.length,
    end: start + marker.length,
  };
}
