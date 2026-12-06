import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeScriptSources,
  remapScriptOutput,
} from '../src/lib/scriptContext.ts';

test('a first cell runs unchanged with no context', () => {
  const merged = mergeScriptSources([], 'R = QQ[x]\nI = ideal(x)');
  assert.equal(merged.code, 'R = QQ[x]\nI = ideal(x)');
  assert.equal(merged.offset, 0);
  assert.equal(merged.included, 0);
});

test('earlier cells are prepended in order with a separating blank line', () => {
  const merged = mergeScriptSources(['a = 1', 'b = 2'], 'c = a + b');
  assert.equal(merged.code, 'a = 1\n\nb = 2\n\nc = a + b');
  assert.equal(merged.offset, 4);
  assert.equal(merged.included, 2);
});

test('blank earlier cells do not count as context', () => {
  const merged = mergeScriptSources(['   ', 'a = 1\n'], 'b = 2');
  assert.equal(merged.code, 'a = 1\n\nb = 2');
  assert.equal(merged.offset, 2);
  assert.equal(merged.included, 1);
});

test('multi-line cells keep their internal lines', () => {
  const merged = mergeScriptSources(['x = 1\ny = 2'], 'z = x + y');
  assert.equal(merged.code, 'x = 1\ny = 2\n\nz = x + y');
  assert.equal(merged.offset, 3);
});

test('diagnostics in prepended context are dropped', () => {
  const output = [
    '/tmp/tau-abc.m2:1:5: error: context problem',
    '/tmp/tau-abc.m2:4:2: error: current problem',
    'stdio:4:2: error: current problem again',
  ].join('\n');
  const remapped = remapScriptOutput(output, 3);
  assert.equal(
    remapped,
    ['/tmp/tau-abc.m2:1:2: error: current problem', 'stdio:1:2: error: current problem again'].join(
      '\n',
    ),
  );
});

test('polymake perl-style locations are shifted', () => {
  const output = [
    'at /tmp/tau-abc.pl line 2.',
    'at /tmp/tau-abc.pl line 7.',
  ].join('\n');
  assert.equal(remapScriptOutput(output, 4), 'at /tmp/tau-abc.pl line 3.');
});

test('timestamps and plain output are left alone', () => {
  const output = ['12:34:56 hello', 'Ideal: 3', 'something at line 9'].join('\n');
  assert.equal(remapScriptOutput(output, 5), output);
});

test('a zero offset leaves the output untouched', () => {
  const output = 'stdio:1:2: error: nope';
  assert.equal(remapScriptOutput(output, 0), output);
});
