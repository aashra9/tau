export interface MergedScriptSource {
  /** Prior cells followed by the current cell. */
  code: string;
  /** How many lines were prepended before the current cell's own code. */
  offset: number;
  /** How many prior cells contributed context. */
  included: number;
}

/**
 * Macaulay2 and Polymake have no notebook kernel, so continuity comes from
 * prepending the cells that already proved successful. Their statements are
 * plain top-level code, so — unlike Lean — no imports need to be hoisted.
 */
export function mergeScriptSources(
  previous: readonly string[],
  current: string,
): MergedScriptSource {
  const usable = previous.filter((source) => source.trim().length > 0);
  if (usable.length === 0) {
    return { code: current, offset: 0, included: 0 };
  }

  const lines: string[] = [];
  for (const source of usable) {
    lines.push(...source.replace(/\s+$/, '').split('\n'));
    lines.push('');
  }
  const offset = lines.length;
  lines.push(...current.split('\n'));

  return { code: lines.join('\n'), offset, included: usable.length };
}

/** A path-like diagnostic prefix, so timestamps such as `12:34:` are ignored. */
function isSourceReference(value: string): boolean {
  return (
    value === 'stdio' ||
    value === 'input' ||
    value === 'script' ||
    value === 'eval' ||
    /[/\\]/.test(value) ||
    /\.[A-Za-z0-9]+$/.test(value)
  );
}

/**
 * Return the shifted line, `null` when it belongs to prepended context, or the
 * line unchanged when it carries no recognizable diagnostic location.
 */
function shiftDiagnostic(line: string, offset: number): string | null {
  // path:line:column: message (Lean, GCC, and M2 style)
  let match = /^(\s*)(.*?):(\d+):(\d+):(.*)$/.exec(line);
  if (match && isSourceReference(match[2])) {
    const lineNumber = Number(match[3]);
    if (lineNumber <= offset) return null;
    return `${match[1]}${match[2]}:${lineNumber - offset}:${match[4]}:${match[5]}`;
  }

  // path:line: message
  match = /^(\s*)(.*?):(\d+):(.*)$/.exec(line);
  if (match && isSourceReference(match[2])) {
    const lineNumber = Number(match[3]);
    if (lineNumber <= offset) return null;
    return `${match[1]}${match[2]}:${lineNumber - offset}:${match[4]}`;
  }

  // Perl style used by Polymake: "at /tmp/tau-xxx.pl line 7."
  match = /^(\s*)(.*?\bat\s+)(\S+)(\s+line\s+)(\d+)(.*)$/.exec(line);
  if (match) {
    const lineNumber = Number(match[5]);
    if (lineNumber <= offset) return null;
    return `${match[1]}${match[2]}${match[3]}${match[4]}${lineNumber - offset}${match[6]}`;
  }

  return line;
}

/**
 * Drop diagnostics that belong to prepended context and shift the rest back to
 * the current cell's line numbers.
 */
export function remapScriptOutput(output: string, offset: number): string {
  if (offset <= 0) return output;
  const kept: string[] = [];
  for (const line of output.split('\n')) {
    const shifted = shiftDiagnostic(line, offset);
    if (shifted === null) continue;
    kept.push(shifted);
  }
  return kept.join('\n').replace(/^\n+/, '');
}
