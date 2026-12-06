import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeLeanSources, remapLeanOutput } from '../src/lib/leanContext.ts';

test('prior Lean cells are prepended and the offset points at the current cell', () => {
  const merged = mergeLeanSources(
    ['def double (n : Nat) : Nat := n + n', 'theorem t : 1 + 1 = 2 := rfl'],
    '#check double',
  );
  assert.equal(merged.included, 2);
  assert.equal(
    merged.code,
    'def double (n : Nat) : Nat := n + n\n\ntheorem t : 1 + 1 = 2 := rfl\n\n#check double',
  );
  assert.equal(merged.offset, 4);
});

test('imports are hoisted and deduplicated across cells', () => {
  const merged = mergeLeanSources(
    ['import Mathlib\n\nopen Nat', 'import Mathlib'],
    'import Mathlib\n\nexample : True := trivial',
  );
  assert.equal(merged.code, 'import Mathlib\nopen Nat\n\nexample : True := trivial');
  assert.equal(merged.offset, 3);
});

test('empty prior cells do not shift the offset', () => {
  const merged = mergeLeanSources(['', '   \n'], 'example : True := trivial');
  assert.equal(merged.included, 0);
  assert.equal(merged.offset, 0);
  assert.equal(merged.code, 'example : True := trivial');
});

test('diagnostics from context are dropped and the rest are shifted', () => {
  const output = [
    '/tmp/tau.lean:2:4: error: context problem',
    '/tmp/tau.lean:7:1: error: unknown identifier',
    '  some continuation',
    '/tmp/tau.lean:9:2: warning: unused variable',
  ].join('\n');
  assert.equal(
    remapLeanOutput(output, 5),
    [
      '/tmp/tau.lean:2:1: error: unknown identifier',
      '  some continuation',
      '/tmp/tau.lean:4:2: warning: unused variable',
    ].join('\n'),
  );
});

test('remapping with no context leaves output untouched', () => {
  const output = '/tmp/tau.lean:3:1: error: nope';
  assert.equal(remapLeanOutput(output, 0), output);
});
