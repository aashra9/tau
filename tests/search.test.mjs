import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSearchMatches,
  expandReplacement,
  replaceInSource,
  searchPreview,
} from '../src/lib/search.ts';

const doc = {
  format: 'tau',
  version: 1,
  title: 'T',
  cells: [
    { id: 'a', kind: 'markdown', source: 'hello world\nsecond hello' },
    { id: 'b', kind: 'python', source: 'print(1)', output: 'hello from output' },
  ],
};

test('search finds matches in sources and outputs with line numbers', () => {
  const matches = buildSearchMatches(doc, 'hello');
  assert.deepEqual(
    matches.map((match) => [match.cellId, match.field, match.line]),
    [
      ['a', 'source', 1],
      ['a', 'source', 2],
      ['b', 'output', 1],
    ],
  );
  for (const match of matches) {
    assert.equal(match.preview.slice(match.previewIndex, match.previewIndex + 5), 'hello');
  }
});

test('search is case-insensitive and ignores blank queries', () => {
  assert.equal(buildSearchMatches(doc, '   ').length, 0);
  assert.equal(buildSearchMatches(doc, 'HELLO').length, 3);
});

test('long lines are windowed around the match', () => {
  const line = `${'x'.repeat(200)}needle${'y'.repeat(200)}`;
  const match = searchPreview(line, 200);
  assert.ok(match.preview.startsWith('…'));
  assert.ok(match.preview.endsWith('…'));
  assert.equal(match.preview.slice(match.previewIndex, match.previewIndex + 6), 'needle');
});

test('leading indentation is trimmed and the match index follows', () => {
  const match = searchPreview('        indented needle here', 17);
  assert.equal(match.preview, 'indented needle here');
  assert.equal(match.preview.slice(match.previewIndex, match.previewIndex + 6), 'needle');
});

test('case-sensitive search narrows matches', () => {
  assert.equal(buildSearchMatches(doc, 'HELLO', { caseSensitive: true }).length, 0);
  assert.equal(buildSearchMatches(doc, 'hello', { caseSensitive: true }).length, 3);
});

test('regex search matches patterns and reports their length', () => {
  const matches = buildSearchMatches(doc, 'h\\w+o', { regex: true });
  assert.ok(matches.length >= 3);
  for (const match of matches) assert.equal(match.length, 5);
});

test('an invalid regex matches nothing instead of throwing', () => {
  assert.deepEqual(buildSearchMatches(doc, '[unclosed', { regex: true }), []);
});

test('literal replacement keeps $ and replaces every match', () => {
  assert.equal(replaceInSource('a x b x', 'x', '$1'), 'a $1 b $1');
});

test('regex replacement supports group references', () => {
  assert.equal(replaceInSource('a1 b2', '([a-z])(\\d)', '$2$1', { regex: true }), '1a 2b');
  assert.equal(expandReplacement('$2$1', 'a1', '([a-z])(\\d)', { regex: true }), '1a');
});
