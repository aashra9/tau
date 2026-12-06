import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cellRunMark,
  changedCellIds,
  isRunnableCell,
  runMarkLabel,
  staleCellIds,
} from '../src/lib/runState.ts';

const cell = (patch = {}) => ({ id: 'a', kind: 'python', source: 'print(1)', ...patch });

test('only executable cells are runnable', () => {
  assert.equal(isRunnableCell(cell()), true);
  assert.equal(isRunnableCell(cell({ kind: 'sage' })), true);
  assert.equal(isRunnableCell(cell({ kind: 'macaulay2' })), true);
  assert.equal(isRunnableCell(cell({ kind: 'polymake' })), true);
  assert.equal(isRunnableCell(cell({ kind: 'oscar' })), true);
  assert.equal(isRunnableCell(cell({ kind: 'z3' })), true);
  assert.equal(isRunnableCell(cell({ kind: 'dafny' })), true);
  assert.equal(isRunnableCell(cell({ kind: 'verilog' })), true);
  assert.equal(isRunnableCell(cell({ kind: 'lean' })), true);
  assert.equal(isRunnableCell(cell({ kind: 'latex' })), false);
  assert.equal(isRunnableCell(cell({ kind: 'markdown' })), false);
});

test('a busy cell is running regardless of its stored status', () => {
  assert.equal(cellRunMark(cell(), undefined, true), 'running');
  assert.equal(cellRunMark(cell({ status: 'running' }), undefined), 'running');
  assert.equal(cellRunMark(cell({ kind: 'markdown', status: 'running' }), undefined), 'idle');
});

test('editing after a run marks the cell changed', () => {
  const ran = cell({ source: 'print(2)', status: 'ok' });
  assert.equal(cellRunMark(ran, 'print(2)'), 'ok');
  assert.equal(cellRunMark(ran, 'print(1)'), 'changed');
  assert.equal(cellRunMark(ran, undefined), 'ok');
});

test('an unrun cell is idle, and errors show when unchanged', () => {
  assert.equal(cellRunMark(cell(), undefined), 'idle');
  assert.equal(cellRunMark(cell({ status: 'error' }), 'print(1)'), 'error');
  assert.equal(cellRunMark(cell({ status: 'error' }), 'other'), 'changed');
});

test('changedCellIds only reports runnable cells edited since their run', () => {
  const cells = [
    cell({ id: 'a', source: 'a1' }),
    cell({ id: 'b', kind: 'markdown', source: 'b1' }),
    cell({ id: 'c', kind: 'lean', source: 'c1' }),
    cell({ id: 'd', source: 'd1' }),
  ];
  const sources = { a: 'a0', b: 'b0', c: 'c1' };
  assert.deepEqual(changedCellIds(cells, sources), ['a']);
  assert.deepEqual(changedCellIds(cells, {}), []);
});

test('every mark has a label except idle', () => {
  assert.equal(runMarkLabel('idle'), '');
  for (const mark of ['running', 'ok', 'error', 'changed']) {
    assert.ok(runMarkLabel(mark).length > 0);
  }
});

test('staleCellIds flags later cells when an earlier shared-context cell changed', () => {
  const cells = [
    cell({ id: 'a', source: 'a2' }),
    cell({ id: 'b', source: 'b1' }),
    cell({ id: 'c', kind: 'lean', source: 'c1' }),
    cell({ id: 'd', kind: 'markdown', source: 'd1' }),
    cell({ id: 'e', source: 'e1' }),
  ];
  const sources = { a: 'a1', b: 'b1', c: 'c1', e: 'e1' };
  // `a` changed after `b` and `e` ran; Lean `c` is unaffected by Python cells.
  assert.deepEqual(staleCellIds(cells, sources), ['b', 'e']);
});

test('staleCellIds ignores cells that never ran and unrun earlier cells', () => {
  const cells = [cell({ id: 'a', source: 'a1' }), cell({ id: 'b', source: 'b1' })];
  assert.deepEqual(staleCellIds(cells, { b: 'b1' }), []);
  assert.deepEqual(staleCellIds(cells, {}), []);
});

test('staleCellIds keeps each one-shot runtime in its own context group', () => {
  const cells = [
    cell({ id: 'm1', kind: 'macaulay2', source: 'm1v2' }),
    cell({ id: 'm2', kind: 'macaulay2', source: 'm2v1' }),
    cell({ id: 'p1', kind: 'polymake', source: 'p1v1' }),
    cell({ id: 'o1', kind: 'oscar', source: 'o1v2' }),
    cell({ id: 'o2', kind: 'oscar', source: 'o2v1' }),
    cell({ id: 'z1', kind: 'z3', source: 'z1v2' }),
    cell({ id: 'z2', kind: 'z3', source: 'z2v1' }),
    cell({ id: 'd1', kind: 'dafny', source: 'd1v2' }),
    cell({ id: 'd2', kind: 'dafny', source: 'd2v1' }),
    cell({ id: 'v1', kind: 'verilog', source: 'v1v2' }),
    cell({ id: 'v2', kind: 'verilog', source: 'v2v1' }),
    cell({ id: 'l1', kind: 'lean', source: 'l1v1' }),
  ];
  const sources = {
    m1: 'm1v1',
    m2: 'm2v1',
    p1: 'p1v1',
    o1: 'o1v1',
    o2: 'o2v1',
    z1: 'z1v1',
    z2: 'z2v1',
    d1: 'd1v1',
    d2: 'd2v1',
    v1: 'v1v1',
    v2: 'v2v1',
    l1: 'l1v1',
  };
  // Only the later cell of each changed runtime shares its context.
  assert.deepEqual(staleCellIds(cells, sources), ['m2', 'o2', 'z2', 'd2', 'v2']);
});
