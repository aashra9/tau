export interface MergedLeanSource {
  /** Prior cells plus the current cell, with imports hoisted to the top. */
  code: string;
  /** How many lines were prepended before the current cell's own code. */
  offset: number;
  /** How many prior Lean cells contributed context. */
  included: number;
}

function splitImports(source: string): { imports: string[]; body: string } {
  const lines = source.split('\n');
  const imports: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (/^\s*import\s+/.test(line)) {
      imports.push(line.trim());
      index += 1;
    } else if (imports.length > 0 && /^\s*$/.test(line)) {
      index += 1;
    } else {
      break;
    }
  }
  return { imports, body: lines.slice(index).join('\n') };
}

/**
 * Lean has no notebook kernel, so continuity comes from prepending the cells
 * that already proved successful. Imports must stay at the top of a Lean file,
 * so they are collected and deduped before the combined bodies.
 */
export function mergeLeanSources(
  previous: readonly string[],
  current: string,
): MergedLeanSource {
  const currentParts = splitImports(current);
  const previousParts = previous
    .map(splitImports)
    .filter((part) => part.body.trim().length > 0);

  const imports = [
    ...new Set([
      ...previousParts.flatMap((part) => part.imports),
      ...currentParts.imports,
    ]),
  ];

  const lines: string[] = [...imports];
  for (const part of previousParts) {
    if (lines.length > imports.length) lines.push('');
    lines.push(...part.body.split('\n'));
  }
  if (lines.length > imports.length) lines.push('');

  const offset = lines.length;
  lines.push(...currentParts.body.split('\n'));

  return { code: lines.join('\n'), offset, included: previousParts.length };
}

/**
 * Drop diagnostics that belong to prepended context and shift the rest back to
 * the current cell's line numbers.
 */
export function remapLeanOutput(output: string, offset: number): string {
  if (offset <= 0) return output;
  const kept: string[] = [];
  for (const line of output.split('\n')) {
    const match = /^(.*?):(\d+):(\d+):(.*)$/.exec(line);
    if (!match) {
      kept.push(line);
      continue;
    }
    const lineNumber = Number(match[2]);
    if (lineNumber <= offset) continue;
    kept.push(`${match[1]}:${lineNumber - offset}:${match[3]}:${match[4]}`);
  }
  return kept.join('\n').replace(/^\n+/, '');
}
