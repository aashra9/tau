import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnosticOffset, parseLeanDiagnostics } from '../src/lib/lean.ts';

test('Lean diagnostics are parsed with severity, location, and wrapped context', () => {
  const output = [
    '/tmp/Test.lean:3:12: error: unknown identifier ‘foo’',
    '  Did you mean ‘bar’?',
    '/tmp/Test.lean:1:1: warning: unused variable `x`',
    'Some unrelated compiler chatter',
    '/tmp/Test.lean:5:2: information: try `simp`',
  ].join('\n');

  const diagnostics = parseLeanDiagnostics(output);
  assert.equal(diagnostics.length, 3);
  assert.deepEqual(
    diagnostics.map((item) => [item.severity, item.line, item.column]),
    [
      ['error', 3, 12],
      ['warning', 1, 1],
      ['info', 5, 2],
    ],
  );
  assert.equal(diagnostics[0].message, 'unknown identifier ‘foo’\nDid you mean ‘bar’?');
});

test('output with no diagnostics parses to an empty list', () => {
  assert.deepEqual(parseLeanDiagnostics('Build completed successfully.\n'), []);
});

test('diagnostic offsets convert a 1-based line and column to a selection', () => {
  const source = 'abc\ndefg\nhi';
  assert.equal(diagnosticOffset(source, 1, 1), 0);
  assert.equal(diagnosticOffset(source, 2, 3), 6);
  assert.equal(diagnosticOffset(source, 3, 99), 11);
});

test('diagnostic offsets clamp out-of-range locations', () => {
  const source = 'abc\ndef';
  assert.equal(diagnosticOffset(source, 0, 0), 0);
  assert.equal(diagnosticOffset(source, 99, 99), 7);
});
