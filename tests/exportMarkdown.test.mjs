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
