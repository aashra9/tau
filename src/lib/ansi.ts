export interface AnsiSpan {
  text: string;
  color?: string;
  bold?: boolean;
}

const COLORS: Record<number, string> = {
  30: '#6f7a6d',
  31: '#d98c78',
  32: '#8ebc78',
  33: '#d8b672',
  34: '#8ec7d8',
  35: '#c9a3d8',
  36: '#86c5a5',
  37: '#c9cec5',
  90: '#899386',
  91: '#e8a08c',
  92: '#a8d68e',
  93: '#e8c684',
  94: '#a8dce8',
  95: '#d8b3e8',
  96: '#9ad8b8',
  97: '#e9e8e4',
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: ESC is the ANSI escape prefix this parser matches.
const ANSI_PATTERN = /\x1b\[([0-9;]*)m/g;

/** Split terminal output into styled spans for the common SGR color codes. */
export function parseAnsi(text: string): AnsiSpan[] {
  const spans: AnsiSpan[] = [];
  let color: string | undefined;
  let bold = false;
  let lastIndex = 0;

  const push = (value: string) => {
    if (!value) return;
    spans.push({ text: value, color, bold });
  };

  for (const match of text.matchAll(ANSI_PATTERN)) {
    const start = match.index ?? 0;
    push(text.slice(lastIndex, start));
    lastIndex = start + match[0].length;

    const codes = match[1].split(';').filter(Boolean).map(Number);
    if (codes.length === 0) codes.push(0);
    for (const code of codes) {
      if (code === 0) {
        color = undefined;
        bold = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 22) {
        bold = false;
      } else if (code === 39) {
        color = undefined;
      } else if (COLORS[code]) {
        color = COLORS[code];
      }
    }
  }

  push(text.slice(lastIndex));
  return spans;
}
