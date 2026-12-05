export type LeanSeverity = 'error' | 'warning' | 'info';

export interface LeanDiagnostic {
  severity: LeanSeverity;
  line: number;
  column: number;
  message: string;
}

// Lean prints diagnostics as `<file>:<line>:<column>: <severity>: <message>`.
const DIAGNOSTIC_PATTERN = /^(?:.*?):(\d+):(\d+):\s*(error|warning|info(?:rmation)?):\s*(.*)$/;

function severityOf(label: string): LeanSeverity {
  if (label.startsWith('error')) return 'error';
  if (label.startsWith('warning')) return 'warning';
  return 'info';
}

/** Extract structured Lean diagnostics from raw compiler output. */
export function parseLeanDiagnostics(output: string): LeanDiagnostic[] {
  const diagnostics: LeanDiagnostic[] = [];

  for (const line of output.split('\n')) {
    const match = DIAGNOSTIC_PATTERN.exec(line.trim());
    if (match) {
      diagnostics.push({
        severity: severityOf(match[3]),
        line: Number(match[1]),
        column: Number(match[2]),
        message: match[4],
      });
      continue;
    }

    // Lean wraps long messages onto indented continuation lines.
    const previous = diagnostics[diagnostics.length - 1];
    if (previous && line.trim() && /^\s+/.test(line)) {
      previous.message += `\n${line.trim()}`;
    }
  }

  return diagnostics;
}

/** Convert a 1-based line/column pair into a textarea selection offset. */
export function diagnosticOffset(source: string, line: number, column: number): number {
  const lines = source.split('\n');
  const index = Math.min(Math.max(line - 1, 0), lines.length - 1);
  let offset = 0;
  for (let i = 0; i < index; i += 1) offset += lines[i].length + 1;
  const target = lines[index] ?? '';
  return offset + Math.min(Math.max(column - 1, 0), target.length);
}
