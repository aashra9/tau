import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cloneExampleDocument,
  createBlankDocument,
  documentFilename,
  EXAMPLE_DOCUMENT,
  ensureExtension,
  isFreshNotebook,
  MAX_CELL_OUTPUT_CHARS,
  MAX_CELL_SOURCE_CHARS,
  MAX_DOCUMENT_CELLS,
  MAX_DOCUMENT_TITLE_CHARS,
  parseDocument,
  serializeDocument,
} from '../src/lib/document.ts';

test('a blank notebook has one empty Markdown cell and the default title', () => {
  const doc = createBlankDocument();
  assert.equal(doc.format, 'tau');
  assert.equal(doc.version, 1);
  assert.equal(doc.cells.length, 1);
  assert.equal(doc.cells[0].kind, 'markdown');
  assert.equal(doc.cells[0].source, '');
  assert.ok(doc.title.length > 0);
  assert.equal(isFreshNotebook(doc), true);
});

test('a notebook stops being fresh once anything is written or run', () => {
  assert.equal(isFreshNotebook({ ...createBlankDocument(), cells: [] }), false);
  const written = createBlankDocument();
  written.cells[0].source = 'hello';
  assert.equal(isFreshNotebook(written), false);

  const ran = createBlankDocument();
  ran.cells[0].output = 'result';
  assert.equal(isFreshNotebook(ran), false);

  const whitespace = createBlankDocument();
  whitespace.cells[0].source = '   \n';
  assert.equal(isFreshNotebook(whitespace), true);
});

test('the example notebook clones deeply', () => {
  const clone = cloneExampleDocument();
  assert.notEqual(clone.cells, EXAMPLE_DOCUMENT.cells);
  assert.notEqual(clone.cells[0], EXAMPLE_DOCUMENT.cells[0]);
  clone.cells[0].source = 'changed';
  assert.notEqual(EXAMPLE_DOCUMENT.cells[0].source, 'changed');
});

test('parsing rejects foreign and unsupported files', () => {
  assert.throws(() => parseDocument('not json'), /valid JSON/);
  assert.throws(() => parseDocument('[]'), /not a Tau document/);
  assert.throws(() => parseDocument('{"format":"other"}'), /not a Tau document/);
  assert.throws(
    () => parseDocument('{"format":"tau","version":2,"cells":[]}'),
    /Unsupported Tau version/,
  );
});

test('parsing repairs ids, kinds, sources, layouts, and the title', () => {
  const doc = parseDocument(
    JSON.stringify({
      format: 'tau',
      cells: [
        { id: 'x', kind: 'python', source: 'print(1)', layout: 'side-by-side' },
        { id: 'x', kind: 'nonsense', source: 42, layout: 'diagonal' },
        { kind: 'lean' },
      ],
    }),
  );
  assert.equal(doc.title, 'Untitled mathematical research');
  assert.equal(doc.cells.length, 3);
  assert.equal(doc.cells[0].id, 'x');
  assert.equal(new Set(doc.cells.map((cell) => cell.id)).size, 3);
  assert.equal(doc.cells[0].layout, 'side-by-side');
  assert.equal(doc.cells[1].kind, 'markdown');
  assert.equal(doc.cells[1].source, '');
  assert.equal(doc.cells[1].layout, undefined);
  assert.equal(doc.cells[2].kind, 'lean');
});

test('parsing an empty cell list adds a blank cell', () => {
  const doc = parseDocument('{"format":"tau","title":"Named","cells":[]}');
  assert.equal(doc.title, 'Named');
  assert.equal(doc.cells.length, 1);
  assert.equal(doc.cells[0].kind, 'markdown');
});

test('rich displays survive a save and load round-trip', () => {
  const doc = createBlankDocument();
  doc.cells = [
    {
      id: 's',
      kind: 'sage',
      source: 'show(plot(sin(x)))',
      output: '',
      displays: [
        { mime: 'image/png', data: 'aGVsbG8=' },
        { mime: 'image/svg+xml', data: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
        { mime: 'text/latex', data: '\\frac{1}{3} x^{3}' },
        { mime: 'text/html', data: '<html>scene</html>' },
        { mime: 'application/vnd.tau.scene3d+json', data: '{"bounds":[]}' },
      ],
    },
  ];
  const saved = JSON.parse(JSON.stringify(serializeDocument(doc)));
  const parsed = parseDocument(JSON.stringify(saved));
  assert.deepEqual(parsed.cells[0].displays, [
    { mime: 'image/png', data: 'aGVsbG8=' },
    { mime: 'image/svg+xml', data: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
    { mime: 'text/latex', data: '\\frac{1}{3} x^{3}' },
    { mime: 'text/html', data: '<html>scene</html>' },
    { mime: 'application/vnd.tau.scene3d+json', data: '{"bounds":[]}' },
  ]);

  // Unknown MIME types and malformed entries are dropped on load.
  saved.cells[0].displays.push(
    { mime: 'application/pdf', data: 'JVBERi0=' },
    { mime: 'image/png' },
    { mime: 'text/latex', data: 42 },
  );
  const filtered = parseDocument(JSON.stringify(saved));
  assert.equal(filtered.cells[0].displays?.length, 5);
});

test('Macaulay2, Polymake, Oscar, and Z3 cells survive a save and load round-trip', () => {
  const doc = createBlankDocument();
  doc.cells = [
    { id: 'm', kind: 'macaulay2', source: 'R = QQ[x,y]' },
    { id: 'p', kind: 'polymake', source: '$c = cube(3);' },
    { id: 'o', kind: 'oscar', source: 'using Oscar' },
    { id: 'z', kind: 'z3', source: '(check-sat)' },
    { id: 'd', kind: 'dafny', source: 'method M() { }' },
    { id: 'v', kind: 'verilog', source: 'module M; endmodule' },
  ];
  const saved = JSON.parse(JSON.stringify(serializeDocument(doc)));
  const parsed = parseDocument(JSON.stringify(saved));
  assert.deepEqual(
    parsed.cells.map((cell) => cell.kind),
    ['macaulay2', 'polymake', 'oscar', 'z3', 'dafny', 'verilog'],
  );
  assert.equal(parsed.cells[0].source, 'R = QQ[x,y]');
  assert.equal(parsed.cells[1].source, '$c = cube(3);');
  assert.equal(parsed.cells[2].source, 'using Oscar');
  assert.equal(parsed.cells[3].source, '(check-sat)');
  assert.equal(parsed.cells[4].source, 'method M() { }');
  assert.equal(parsed.cells[5].source, 'module M; endmodule');
});

test('parsing rejects files that exceed the size limits', () => {
  const tooMany = {
    format: 'tau',
    cells: Array.from({ length: MAX_DOCUMENT_CELLS + 1 }, () => ({ kind: 'text', source: '' })),
  };
  assert.throws(() => parseDocument(JSON.stringify(tooMany)), /cell limit/);

  const hugeSource = {
    format: 'tau',
    cells: [{ kind: 'text', source: 'x'.repeat(MAX_CELL_SOURCE_CHARS + 1) }],
  };
  assert.throws(() => parseDocument(JSON.stringify(hugeSource)), /too large/);

  const hugeOutput = {
    format: 'tau',
    cells: [{ kind: 'text', source: '', output: 'x'.repeat(MAX_CELL_OUTPUT_CHARS + 1) }],
  };
  assert.throws(() => parseDocument(JSON.stringify(hugeOutput)), /too much saved output/);
});

test('parsing truncates an overlarge title instead of rejecting the file', () => {
  const doc = parseDocument(
    JSON.stringify({
      format: 'tau',
      title: 't'.repeat(MAX_DOCUMENT_TITLE_CHARS + 50),
      cells: [],
    }),
  );
  assert.equal(doc.title.length, MAX_DOCUMENT_TITLE_CHARS);
});

test('filenames are slugged and extensions are only added when missing', () => {
  assert.equal(
    documentFilename('Untitled mathematical research', 'tau'),
    'Untitled-mathematical-research.tau',
  );
  assert.equal(documentFilename('  ', 'md'), 'untitled.md');
  assert.equal(documentFilename('Théorème de Stokes', 'tau'), 'Theoreme-de-Stokes.tau');
  assert.equal(documentFilename('数学ノート', 'tau'), '数学ノート.tau');
  assert.equal(ensureExtension('/notes/algebra.tau', 'tau'), '/notes/algebra.tau');
  assert.equal(ensureExtension('/notes/algebra.TAU', 'tau'), '/notes/algebra.TAU');
  assert.equal(ensureExtension('/notes/algebra', 'tau'), '/notes/algebra.tau');
  assert.equal(ensureExtension('/notes/report.final', 'tau'), '/notes/report.final.tau');
  assert.equal(ensureExtension('/notes/report.md', 'tau'), '/notes/report.md.tau');
  assert.equal(ensureExtension('/notes/my.folder/algebra', 'md'), '/notes/my.folder/algebra.md');
});

test('a cell view preference round-trips and invalid values are dropped', () => {
  const doc = parseDocument(
    JSON.stringify({
      format: 'tau',
      version: 1,
      title: 'views',
      cells: [
        { id: 'a', kind: 'markdown', source: 'x', view: 'input' },
        { id: 'b', kind: 'sage', source: 'y', view: 'output' },
        { id: 'c', kind: 'sage', source: 'z', view: 'sideways' },
      ],
    }),
  );
  assert.equal(doc.cells[0].view, 'input');
  assert.equal(doc.cells[1].view, 'output');
  assert.equal(doc.cells[2].view, undefined);
  const saved = serializeDocument(doc);
  assert.equal(saved.cells[0].view, 'input');
  assert.equal(saved.cells[1].view, 'output');
});
