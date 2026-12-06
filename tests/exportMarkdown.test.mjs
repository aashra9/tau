import test from 'node:test';
import assert from 'node:assert/strict';
import { cellToMarkdown, documentToMarkdown } from '../src/lib/exportMarkdown.ts';
test('prose cells keep their Markdown source', () => {
  assert.equal(
    cellToMarkdown({ id: '1', kind: 'markdown', source: '## Hi\n\nSome $x$.' }),
    '## Hi\n\nSome $x$.',
  );
});

test('code cells are fenced with a language and followed by output', () => {
  assert.equal(
    cellToMarkdown({ id: '2', kind: 'sage', source: 'print(1)', output: '1' }),
    '```python\nprint(1)\n```\n\n```output\n1\n```',
  );
  assert.equal(
    cellToMarkdown({ id: '3', kind: 'lean', source: 'example : True := by\n  trivial' }),
    '```lean\nexample : True := by\n  trivial\n```',
  );
  assert.equal(
    cellToMarkdown({ id: '4', kind: 'oscar', source: 'using Oscar' }),
    '```julia\nusing Oscar\n```',
  );
  assert.equal(
    cellToMarkdown({ id: '5', kind: 'z3', source: '(check-sat)' }),
    '```smt2\n(check-sat)\n```',
  );
});

test('rich displays are exported with the output', () => {
  const cell = {
    id: 'd',
    kind: 'sage',
    source: 'show(plot(sin(x)))',
    output: '',
    displays: [
      { mime: 'image/png', data: 'aGVsbG8=' },
      { mime: 'text/latex', data: '\\frac{1}{3} x^{3}' },
      { mime: 'text/html', data: '<html>scene</html>' },
      { mime: 'application/vnd.tau.scene3d+json', data: '{"bounds":[]}' },
    ],
  };
  assert.equal(
    cellToMarkdown(cell),
    [
      '```python\nshow(plot(sin(x)))\n```',
      '![output](data:image/png;base64,aGVsbG8=)',
      '$$\\frac{1}{3} x^{3}$$',
      '*[Interactive 3D output is only available in Tau.]*',
      '*[Interactive 3D output is only available in Tau.]*',
    ].join('\n\n'),
  );
  assert.equal(
    cellToMarkdown(cell, { includeOutputs: false }),
    '```python\nshow(plot(sin(x)))\n```',
  );
});

test('a whole document starts with its title', () => {
  const markdown = documentToMarkdown({
    format: 'tau',
    version: 1,
    title: 'My notes',
    cells: [
      { id: 'a', kind: 'markdown', source: 'Intro' },
      { id: 'b', kind: 'python', source: 'print(2)' },
    ],
  });
  assert.ok(markdown.startsWith('# My notes\n\nIntro'));
  assert.ok(markdown.includes('```python\nprint(2)\n```'));
  assert.ok(markdown.endsWith('\n'));
});

test('export options can drop outputs and add run metadata', () => {
  const cell = {
    id: 'c',
    kind: 'python',
    source: 'print(3)',
    output: '3',
    status: 'ok',
    elapsedMs: 1250,
  };
  assert.equal(
    cellToMarkdown(cell, { includeOutputs: false }),
    '```python\nprint(3)\n```',
  );
  assert.equal(
    cellToMarkdown(cell, { includeMeta: true }),
    '> Python · last run ok · 1.25 s\n\n```python\nprint(3)\n```\n\n```output\n3\n```',
  );
});
