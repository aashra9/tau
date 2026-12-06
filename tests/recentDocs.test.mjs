import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_RECENT_DOCUMENTS,
  addRecentDocument,
  parseRecentDocuments,
  removeRecentDocument,
} from '../src/lib/recentDocs.ts';

const entry = (path, openedAt, title = 'Notebook') => ({ path, title, openedAt });

test('stored recents are validated, deduped, and sorted newest first', () => {
  const parsed = parseRecentDocuments([
    { path: '/notes/a.tau', title: 'A', openedAt: 10 },
    { path: '/notes/a.tau', title: 'A again', openedAt: 99 },
    { path: '  /notes/b.tau  ', openedAt: 5 },
    { path: '', openedAt: 1 },
    { title: 'no path', openedAt: 1 },
    null,
    'nope',
  ]);
  assert.deepEqual(
    parsed.map((item) => [item.path, item.openedAt]),
    [
      ['/notes/a.tau', 10],
      ['/notes/b.tau', 5],
    ],
  );
  assert.equal(parsed[1].title, 'b.tau');
});

test('non-array storage parses to an empty list', () => {
  assert.deepEqual(parseRecentDocuments(null), []);
  assert.deepEqual(parseRecentDocuments({ path: '/x' }), []);
});

test('adding moves an existing path to the front and caps the list', () => {
  let list = [];
  for (let index = 0; index < MAX_RECENT_DOCUMENTS + 2; index += 1) {
    list = addRecentDocument(list, entry(`/notes/${index}.tau`, index));
  }
  assert.equal(list.length, MAX_RECENT_DOCUMENTS);
  assert.equal(list[0].path, `/notes/${MAX_RECENT_DOCUMENTS + 1}.tau`);

  const moved = addRecentDocument(list, entry('/notes/3.tau', 100));
  assert.equal(moved[0].path, '/notes/3.tau');
  assert.equal(moved.filter((item) => item.path === '/notes/3.tau').length, 1);
});

test('removing a path leaves the rest in order', () => {
  const list = [entry('/a', 3), entry('/b', 2), entry('/c', 1)];
  assert.deepEqual(
    removeRecentDocument(list, '/b').map((item) => item.path),
    ['/a', '/c'],
  );
});
