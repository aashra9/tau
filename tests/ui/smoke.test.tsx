import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CellCard } from '../../src/components/CellCard';
import { CommandPalette } from '../../src/components/CommandPalette';
import { parseScene3d } from '../../src/components/Scene3d';
import { SettingsModal } from '../../src/components/SettingsModal';
import { DEFAULT_SETTINGS, SCENE_DISPLAY_MIME } from '../../src/lib/document';
import type { Cell } from '../../src/types';

describe('command palette', () => {
  it('filters and runs a command with the keyboard', () => {
    const run = vi.fn();
    const close = vi.fn();
    render(
      <CommandPalette
        actions={[
          { id: 'run-all', label: 'Run all cells', group: 'Notebook', run },
          { id: 'theme', label: 'Switch to light mode', group: 'View', run: vi.fn() },
        ]}
        onClose={close}
      />,
    );

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'run all' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(run).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('remembers the last command in local storage', () => {
    const run = vi.fn();
    render(
      <CommandPalette
        actions={[{ id: 'export', label: 'Export notebook', group: 'Document', run }]}
        onClose={() => {}}
      />,
    );
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'export' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(run).toHaveBeenCalled();
    const stored = JSON.parse(localStorage.getItem('tau.recent-commands') ?? '[]');
    expect(stored[0]).toBe('export');
  });
});

describe('settings', () => {
  it('toggles restricted network mode from the advanced tab', () => {
    const onChange = vi.fn();
    render(
      <SettingsModal
        settings={{ ...DEFAULT_SETTINGS }}
        tools={{
          sage: true,
          python: true,
          macaulay2: false,
          polymake: false,
          oscar: false,
          z3: false,
          lean: false,
          dafny: false,
          verilog: false,
          mathlib: false,
          pdflatex: true,
        }}
        initialTab="sage"
        onChange={onChange}
        onReset={vi.fn()}
        onRecheck={vi.fn()}
        defaultCellLayout="auto"
        onDefaultCellLayoutChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.click(screen.getByLabelText(/Restricted mode/i));

    expect(onChange).toHaveBeenCalledWith({ restrictedNetwork: true });
  });

  it('shows detected runtime versions', () => {
    render(
      <SettingsModal
        settings={{ ...DEFAULT_SETTINGS }}
        tools={{
          sage: true,
          python: true,
          macaulay2: false,
          polymake: false,
          oscar: false,
          z3: false,
          dafny: false,
          verilog: false,
          lean: true,
          mathlib: true,
          pdflatex: true,
          versions: { python: 'Python 3.14.5', lean: 'Lean 4.20.0' },
          paths: { python: '/usr/bin/python3' },
        }}
        initialTab="python"
        onChange={vi.fn()}
        onReset={vi.fn()}
        onRecheck={vi.fn()}
        defaultCellLayout="auto"
        onDefaultCellLayoutChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Python 3.14.5')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Lean 4' }));
    expect(screen.getByText('Lean 4.20.0')).toBeTruthy();
  });
});

describe('cell displays', () => {
  const noop = vi.fn();

  function renderCell(
    cell: Cell,
    options: {
      trusted?: boolean;
      readingMode?: boolean;
      onViewChange?: (id: string, view: 'input' | 'output') => void;
      onEditingChange?: (id: string, editing: boolean) => void;
    } = {},
  ) {
    return render(
      <CellCard
        cell={cell}
        index={0}
        total={1}
        busy={false}
        runMark="ok"
        dragging={false}
        active={false}
        readingMode={options.readingMode ?? false}
        trusted={options.trusted ?? true}
        editing={false}
        onEditingChange={options.onEditingChange ?? noop}
        onViewChange={options.onViewChange ?? noop}
        collapsed={false}
        canRunFromHere={false}
        canRunAbove={false}
        onSourceChange={noop}
        onRun={noop}
        onCancel={noop}
        onCompile={noop}
        onRunFromHere={noop}
        onRunAbove={noop}
        onOpenSettings={noop}
        onToggleCollapsed={noop}
        onDelete={noop}
        onDragStart={noop}
        onDragEnd={noop}
        onDropOn={noop}
        onMoveBy={noop}
        onMoveTo={noop}
        onInsertAt={noop}
        onChangeLayout={noop}
        onDuplicate={noop}
        onChangeKind={noop}
        onClearOutput={noop}
        onCopyText={noop}
        onFocusCell={noop}
        registerEditor={noop}
        registerCard={noop}
      />,
    );
  }

  it('renders image and LaTeX displays from a run', () => {
    renderCell({
      id: 's',
      kind: 'sage',
      source: 'show(plot(sin(x)))',
      output: '',
      displays: [
        { mime: 'image/png', data: 'aGVsbG8=' },
        { mime: 'text/latex', data: '\\frac{1}{3} x^{3}' },
      ],
    });
    const image = screen.getByRole('img', { name: 'Cell output' }) as HTMLImageElement;
    expect(image.src.startsWith('data:image/png;base64,')).toBe(true);
    expect(document.querySelector('.output-latex .katex')).toBeTruthy();
  });

  it('renders interactive HTML displays in a sandboxed iframe', () => {
    renderCell({
      id: 'h',
      kind: 'sage',
      source: 'P = polytopes.cube()\nP.show()',
      output: '',
      displays: [{ mime: 'text/html', data: '<html><body>scene</body></html>' }],
    });
    const frame = screen.getByTitle('Interactive output') as HTMLIFrameElement;
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.src.startsWith('blob:')).toBe(true);
  });

  it('renders SVG displays as an image, never as a document', () => {
    renderCell({
      id: 'svg',
      kind: 'sage',
      source: 'show(svg_plot)',
      output: '',
      displays: [{ mime: 'image/svg+xml', data: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }],
    });
    const image = screen.getByRole('img', { name: 'Cell output' }) as HTMLImageElement;
    expect(image.src.startsWith('data:image/svg+xml')).toBe(true);
    expect(document.querySelector('.output-html')).toBeNull();
  });

  it('hides saved HTML output until the notebook is trusted', () => {
    renderCell(
      {
        id: 'h',
        kind: 'sage',
        source: 'P = polytopes.cube()\nP.show()',
        output: '',
        fromPreviousSession: true,
        displays: [{ mime: 'text/html', data: '<html><body>scene</body></html>' }],
      },
      { trusted: false },
    );
    expect(screen.queryByTitle('Interactive output')).toBeNull();
    expect(screen.getByText(/hidden until you trust this notebook/i)).toBeTruthy();
  });

  it('renders 3D scene displays natively', async () => {
    renderCell({
      id: 'scene',
      kind: 'sage',
      source: 'P = polytopes.cube()\nP.show()',
      output: '',
      displays: [
        {
          mime: SCENE_DISPLAY_MIME,
          data: JSON.stringify({
            bounds: [
              { x: -1, y: -1, z: -1 },
              { x: 1, y: 1, z: 1 },
            ],
            surfaces: [],
          }),
        },
      ],
    });
    expect(document.querySelector('.output-scene')).toBeTruthy();
    // jsdom has no WebGL; the viewer falls back to an explanatory message.
    expect(await screen.findByText(/needs WebGL/)).toBeTruthy();
  });

  describe('cell panes', () => {
    it('renders prose as a preview by default and reveals the editor on double-click', () => {
      const onViewChange = vi.fn();
      const onEditingChange = vi.fn();
      renderCell(
        { id: 'p', kind: 'markdown', source: '# Rendered heading' },
        { onViewChange, onEditingChange },
      );
      expect(document.querySelector('.preview-card')).toBeTruthy();
      expect(screen.queryByRole('textbox')).toBeNull();

      fireEvent.doubleClick(document.querySelector('.preview-card') as Element);
      expect(onViewChange).toHaveBeenCalledWith('p', 'input');
      expect(onEditingChange).toHaveBeenCalledWith('p', true);
    });

    it('shows the editor and the pane toggle when the stored view is input', () => {
      renderCell({ id: 'p', kind: 'markdown', source: 'text', view: 'input' });
      expect(screen.getByRole('textbox')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Input' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Output' })).toBeTruthy();
    });

    it('keeps prose rendered in reading mode', () => {
      renderCell({ id: 'p', kind: 'markdown', source: '# Heading' }, { readingMode: true });
      expect(document.querySelector('.preview-card')).toBeTruthy();
      expect(screen.queryByRole('textbox')).toBeNull();
    });
  });
});

describe('3D scene data', () => {
  it('accepts a valid scene payload', () => {
    const scene = parseScene3d(
      JSON.stringify({
        bounds: [
          { x: -1, y: -1, z: -1 },
          { x: 1, y: 1, z: 1 },
        ],
      }),
    );
    expect(scene?.bounds[1].x).toBe(1);
  });

  it('rejects malformed payloads', () => {
    expect(parseScene3d('not json')).toBeNull();
    expect(parseScene3d('{"bounds":[]}')).toBeNull();
    expect(parseScene3d('{"bounds":[{"x":0,"y":0,"z":0},{"x":1,"y":1,"z":1}]}')).not.toBeNull();
  });
});
