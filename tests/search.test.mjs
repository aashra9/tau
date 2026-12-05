import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSearchMatches, searchPreview } from '../src/lib/search.ts';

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
