export const LATEX_PREAMBLE =
  '\\documentclass{article}\n\\usepackage{amsmath,amssymb}\n\\begin{document}\n';

export function wrapLatexDocument(body: string): string {
  return `${LATEX_PREAMBLE}${body}\n\\end{document}`;
}
