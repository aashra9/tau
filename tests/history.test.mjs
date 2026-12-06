import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTORY_BYTE_BUDGET,
  HISTORY_LIMIT,
  documentSize,
  trimHistory,
} from '../src/lib/history.ts';
import { createBlankDocument } from '../src/lib/document.ts';

test('trimHistory caps each stack by entry count', () => {
  const doc = createBlankDocument();
  const past = Array.from({ length: HISTORY_LIMIT + 20 }, () => doc);
  const future = Array.from({ length: HISTORY_LIMIT + 5 }, () => doc);
  trimHistory({ past, future });
  assert.equal(past.length, HISTORY_LIMIT);
  assert.equal(future.length, HISTORY_LIMIT);
});

test('trimHistory drops the oldest snapshots past the byte budget', () => {
  const huge = createBlankDocument();
  huge.cells[0].source = 'x'.repeat(HISTORY_BYTE_BUDGET);
  const newest = createBlankDocument();
  const past = [huge, newest];
  trimHistory({ past, future: [] });
  assert.deepEqual(past, [newest]);
});

test('trimHistory keeps the newest entry even when it alone is over budget', () => {
  const huge = createBlankDocument();
  huge.cells[0].source = 'x'.repeat(HISTORY_BYTE_BUDGET);
  const past = [huge];
  trimHistory({ past, future: [] });
  assert.equal(past.length, 1);
});

test('documentSize grows with sources and outputs', () => {
  const doc = createBlankDocument();
  const baseline = documentSize(doc);
  doc.cells[0].source = 'x'.repeat(1000);
  doc.cells[0].output = 'y'.repeat(500);
  assert.ok(documentSize(doc) >= baseline + 1500);
});
