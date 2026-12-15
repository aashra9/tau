import assert from 'node:assert/strict';
import test from 'node:test';
import { clearDraft, loadDraft, saveDraft } from '../src/lib/draft.ts';
import { STORAGE_KEYS } from '../src/lib/storageKeys.ts';

// Node has no IndexedDB or localStorage; the draft module falls back to
// localStorage, so a small in-memory stand-in exercises that path.
const store = new Map();
globalThis.localStorage = {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => {
    store.set(key, String(value));
  },
  removeItem: (key) => {
    store.delete(key);
  },
};

const draft = {
  doc: {
    format: 'tau',
    version: 1,
    title: 'Recovered draft',
    cells: [{ id: 'c1', kind: 'markdown', source: 'unsaved work' }],
  },
  filePath: '/tmp/note.tau',
  savedAt: 1,
};

test('falls back to localStorage when IndexedDB is unavailable', async () => {
  assert.equal(await saveDraft(draft), true);
  const loaded = await loadDraft();
  assert.equal(loaded?.doc.title, 'Recovered draft');
  assert.equal(loaded?.filePath, '/tmp/note.tau');
  await clearDraft();
  assert.equal(await loadDraft(), null);
});

test('a corrupted stored draft is ignored', async () => {
  localStorage.setItem(STORAGE_KEYS.draft, '{not json');
  assert.equal(await loadDraft(), null);
  localStorage.removeItem(STORAGE_KEYS.draft);
});

test('a draft that fails document validation is ignored', async () => {
  localStorage.setItem(
    STORAGE_KEYS.draft,
    JSON.stringify({ ...draft, doc: { format: 'other', cells: [] } }),
  );
  assert.equal(await loadDraft(), null);
  localStorage.removeItem(STORAGE_KEYS.draft);
});
