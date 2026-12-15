import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAnsi } from '../src/lib/ansi.ts';

test('splits colored output into styled spans', () => {
  const spans = parseAnsi('\u001b[31mred\u001b[0m plain');
  assert.deepEqual(spans, [
    { text: 'red', color: '#d98c78', bold: false },
    { text: ' plain', color: undefined, bold: false },
  ]);
});

test('applies and resets bold and colors across multiple codes', () => {
  const spans = parseAnsi('\u001b[1;32mgreen bold\u001b[22m still green\u001b[39m done');
  assert.deepEqual(spans, [
    { text: 'green bold', color: '#8ebc78', bold: true },
    { text: ' still green', color: '#8ebc78', bold: false },
    { text: ' done', color: undefined, bold: false },
  ]);
});

test('plain text is one unstyled span and unknown codes are ignored', () => {
  assert.deepEqual(parseAnsi('hello'), [{ text: 'hello', color: undefined, bold: false }]);
  assert.deepEqual(parseAnsi('\u001b[38;5;196mred'), [
    { text: 'red', color: undefined, bold: false },
  ]);
});
