import test from 'node:test';
import assert from 'node:assert/strict';
import {
  continueMarkdownList,
  handleBackspacePair,
  handleNewline,
  handlePairKey,
  indentSelection,
  wrapInline,
} from '../src/lib/editorAssist.ts';

const state = (value, start, end = start) => ({ value, start, end });

test('Tab indents every selected line and keeps the selection on the block', () => {
  assert.deepEqual(indentSelection(state('a\nb\nc', 2, 4)), {
    value: 'a\n  b\nc',
    start: 2,
    end: 5,
  });
  assert.deepEqual(indentSelection(state('ab', 1)), {
    value: 'a  b',
    start: 3,
    end: 3,
  });
});

test('Shift+Tab removes up to two leading spaces', () => {
  assert.deepEqual(indentSelection(state('  a\n  b', 0, 7), true), {
    value: 'a\nb',
    start: 0,
    end: 3,
  });
  assert.equal(indentSelection(state('abc', 0), true), null);
});

test('brackets pair, wrap selections, and step over closers', () => {
  assert.deepEqual(handlePairKey(state('x', 1), '('), {
    value: 'x()',
    start: 2,
    end: 2,
  });
  assert.deepEqual(handlePairKey(state('hello', 1, 4), '['), {
    value: 'h[ell]o',
    start: 2,
    end: 5,
  });
  assert.deepEqual(handlePairKey(state('()', 1), ')'), {
    value: '()',
    start: 2,
    end: 2,
  });
});

test('quotes pair in prose but not inside words; backticks pair before words', () => {
  assert.equal(handlePairKey(state('don', 3), "'"), null);
  assert.deepEqual(handlePairKey(state('', 0), "'"), {
    value: "''",
    start: 1,
    end: 1,
  });
  assert.deepEqual(handlePairKey(state('word', 0), '`'), {
    value: '``word',
    start: 1,
    end: 1,
  });
});

test('Backspace removes both halves of an empty pair', () => {
  assert.deepEqual(handleBackspacePair(state('()', 1)), {
    value: '',
    start: 0,
    end: 0,
  });
  assert.equal(handleBackspacePair(state('(x)', 2)), null);
});

test('Enter keeps indentation, opens blocks, and splits pairs', () => {
  assert.deepEqual(handleNewline(state('    if x:', 9), 'python'), {
    value: '    if x:\n      ',
    start: 16,
    end: 16,
  });
  assert.deepEqual(handleNewline(state('f()', 2), 'python'), {
    value: 'f(\n  \n)',
    start: 5,
    end: 5,
  });
  assert.deepEqual(handleNewline(state('  intro', 7), 'lean'), {
    value: '  intro\n  ',
    start: 10,
    end: 10,
  });
});

test('LaTeX environments close themselves on Enter', () => {
  const source = '\\begin{align}';
  assert.deepEqual(handleNewline(state(source, source.length), 'latex'), {
    value: '\\begin{align}\n  \n\\end{align}',
    start: 16,
    end: 16,
  });
});

test('Markdown lists increment, continue quotes, and exit on an empty item', () => {
  assert.deepEqual(continueMarkdownList(state('- item', 6)), {
    value: '- item\n- ',
    start: 9,
    end: 9,
  });
  assert.deepEqual(continueMarkdownList(state('3. item', 7)), {
    value: '3. item\n4. ',
    start: 11,
    end: 11,
  });
  assert.deepEqual(continueMarkdownList(state('> hi', 4)), {
    value: '> hi\n> ',
    start: 7,
    end: 7,
  });
  assert.deepEqual(continueMarkdownList(state('- ', 2)), {
    value: '',
    start: 0,
    end: 0,
  });
});

test('inline wrapping handles selections and empty carets', () => {
  assert.deepEqual(wrapInline(state('hello', 0, 5), '**'), {
    value: '**hello**',
    start: 2,
    end: 7,
  });
  assert.deepEqual(wrapInline(state('hi', 1), '*'), {
    value: 'h**i',
    start: 2,
    end: 2,
  });
});
