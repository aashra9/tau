import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CellCard } from '../../src/components/CellCard';
import { CommandPalette } from '../../src/components/CommandPalette';
import { parseScene3d } from '../../src/components/Scene3d';
import { SettingsModal } from '../../src/components/SettingsModal';
import { ToastStack } from '../../src/components/ToastStack';
import { CELL_KINDS, DEFAULT_SETTINGS, SCENE_DISPLAY_MIME } from '../../src/lib/document';
import type { RunMark } from '../../src/lib/runState';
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

describe('cell menus', () => {
  it('renders kind and options menus outside the cell slot with all items', async () => {
    const cell: Cell = { id: 'c1', kind: 'python', source: 'print(1)', output: '1' };
    const noop = vi.fn();
    const { container } = render(
      <div className="cell-slot">
        <CellCard
          cell={cell}
          index={0}
          total={1}
          busy={false}
          runMark="idle"
          stale={false}
          dragging={false}
          active={true}
          readingMode={false}
          trusted={true}
          editing={false}
          onEditingChange={noop}
          onViewChange={noop}
          collapsed={false}
          canRunFromHere={true}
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
        />
      </div>,
    );

    const slot = container.querySelector('.cell-slot');
    expect(slot).toBeTruthy();

    fireEvent.click(screen.getByTitle('Change cell type'));
    const kindMenu = await screen.findByRole('menu', { name: 'Cell type' });
    expect(slot?.contains(kindMenu)).toBe(false);
    expect(kindMenu.querySelectorAll('[role="menuitemradio"]').length).toBe(CELL_KINDS.length);

    fireEvent.click(screen.getByRole('button', { name: 'Cell options' }));
    const optionsMenu = await screen.findByRole('menu', { name: 'Cell options' });
    expect(slot?.contains(optionsMenu)).toBe(false);
    expect(screen.getByRole('menuitem', { name: /Run from here/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Delete/i })).toBeTruthy();
  });
});

describe('cell displays', () => {
  const noop = vi.fn();

  function renderCell(
    cell: Cell,
    options: {
      trusted?: boolean;
      readingMode?: boolean;
      runMark?: RunMark;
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
        runMark={options.runMark ?? 'ok'}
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

  describe('stale output after edits', () => {
    it('keeps previous output visible but marks it stale when a cell is changed', () => {
      renderCell(
        {
          id: 's',
          kind: 'sage',
          source: 'print(2)',
          output: '1',
          status: 'ok',
          view: 'output',
        },
        { runMark: 'changed' },
      );
      expect(screen.getByText('1')).toBeTruthy();
      expect(screen.getByText('Changed')).toBeTruthy();
      expect(screen.getByText('from previous run')).toBeTruthy();
      expect(screen.queryByText('OK')).toBeNull();
      expect(document.querySelector('.output-card.stale')).toBeTruthy();
    });

    it('hides stale Lean diagnostics, but keeps the raw output', () => {
      renderCell(
        {
          id: 'l',
          kind: 'lean',
          source: 'example : Nat := 2',
          output: 'Main.lean:1:1: error: bad\nsomething else',
          status: 'error',
          view: 'output',
        },
        { runMark: 'changed' },
      );
      expect(screen.queryByTitle('Jump to this line')).toBeNull();
      expect(screen.queryByText('1 issue')).toBeNull();
      expect(screen.getByText(/from previous run/)).toBeTruthy();
      expect(screen.getByText('bad', { exact: false })).toBeTruthy();
    });
  });

  it('filters cell types in the kind menu', () => {
    renderCell({ id: 'k', kind: 'markdown', source: '', view: 'input' });
    fireEvent.click(screen.getByTitle('Change cell type'));
    fireEvent.change(screen.getByLabelText('Filter cell types'), { target: { value: 'lean' } });
    expect(screen.getByRole('menuitemradio', { name: /Lean 4/ })).toBeTruthy();
    expect(screen.queryByRole('menuitemradio', { name: /Python/ })).toBeNull();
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

    it('shows the editor and a toggle to output when the stored view is input', () => {
      renderCell({ id: 'p', kind: 'markdown', source: 'text', view: 'input' });
      expect(screen.getByRole('textbox')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Output' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Input' })).toBeNull();
    });

    it('toggles from output back to input and enters editing', () => {
      const onViewChange = vi.fn();
      const onEditingChange = vi.fn();
      renderCell(
        { id: 'p', kind: 'markdown', source: '# Hello', view: 'output' },
        { onViewChange, onEditingChange },
      );
      fireEvent.click(screen.getByRole('button', { name: 'Input' }));
      expect(onViewChange).toHaveBeenCalledWith('p', 'input');
      expect(onEditingChange).toHaveBeenCalledWith('p', true);
    });

    it('reveals the editor from reading mode when Input is clicked', () => {
      const onViewChange = vi.fn();
      const onEditingChange = vi.fn();
      renderCell(
        { id: 'p', kind: 'markdown', source: '# Hello', view: 'output' },
        { onViewChange, onEditingChange, readingMode: true },
      );
      expect(screen.queryByRole('textbox')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Input' }));
      expect(onViewChange).toHaveBeenCalledWith('p', 'input');
      expect(onEditingChange).toHaveBeenCalledWith('p', true);
    });

    it('switches to output when a run finishes', () => {
      const onViewChange = vi.fn();
      const base = {
        id: 'c1',
        kind: 'python' as const,
        source: 'print(1)',
        output: '1',
        view: 'input' as const,
      };
      const { rerender } = render(
        <CellCard
          cell={base}
          index={0}
          total={1}
          busy={true}
          runMark="ok"
          dragging={false}
          active={false}
          readingMode={false}
          trusted={true}
          editing={false}
          onEditingChange={vi.fn()}
          onViewChange={onViewChange}
          collapsed={false}
          canRunFromHere={false}
          canRunAbove={false}
          onSourceChange={vi.fn()}
          onRun={vi.fn()}
          onCancel={vi.fn()}
          onCompile={vi.fn()}
          onRunFromHere={vi.fn()}
          onRunAbove={vi.fn()}
          onOpenSettings={vi.fn()}
          onToggleCollapsed={vi.fn()}
          onDelete={vi.fn()}
          onDragStart={vi.fn()}
          onDragEnd={vi.fn()}
          onDropOn={vi.fn()}
          onMoveBy={vi.fn()}
          onMoveTo={vi.fn()}
          onInsertAt={vi.fn()}
          onChangeLayout={vi.fn()}
          onDuplicate={vi.fn()}
          onChangeKind={vi.fn()}
          onClearOutput={vi.fn()}
          onCopyText={vi.fn()}
          onFocusCell={vi.fn()}
          registerEditor={vi.fn()}
          registerCard={vi.fn()}
        />,
      );
      rerender(
        <CellCard
          cell={{ ...base, output: '1\n' }}
          index={0}
          total={1}
          busy={false}
          runMark="ok"
          dragging={false}
          active={false}
          readingMode={false}
          trusted={true}
          editing={false}
          onEditingChange={vi.fn()}
          onViewChange={onViewChange}
          collapsed={false}
          canRunFromHere={false}
          canRunAbove={false}
          onSourceChange={vi.fn()}
          onRun={vi.fn()}
          onCancel={vi.fn()}
          onCompile={vi.fn()}
          onRunFromHere={vi.fn()}
          onRunAbove={vi.fn()}
          onOpenSettings={vi.fn()}
          onToggleCollapsed={vi.fn()}
          onDelete={vi.fn()}
          onDragStart={vi.fn()}
          onDragEnd={vi.fn()}
          onDropOn={vi.fn()}
          onMoveBy={vi.fn()}
          onMoveTo={vi.fn()}
          onInsertAt={vi.fn()}
          onChangeLayout={vi.fn()}
          onDuplicate={vi.fn()}
          onChangeKind={vi.fn()}
          onClearOutput={vi.fn()}
          onCopyText={vi.fn()}
          onFocusCell={vi.fn()}
          registerEditor={vi.fn()}
          registerCard={vi.fn()}
        />,
      );
      expect(onViewChange).toHaveBeenCalledWith('c1', 'output');
    });

    it('keeps prose rendered in reading mode', () => {
      renderCell({ id: 'p', kind: 'markdown', source: '# Heading' }, { readingMode: true });
      expect(document.querySelector('.preview-card')).toBeTruthy();
      expect(screen.queryByRole('textbox')).toBeNull();
    });

    it('renders text cells as plain prose in reading mode and allows editing', () => {
      const onViewChange = vi.fn();
      const onEditingChange = vi.fn();
      renderCell(
        { id: 't', kind: 'text', source: 'Plain notes here' },
        { readingMode: true, onViewChange, onEditingChange },
      );
      expect(screen.getByText('Plain notes here')).toBeTruthy();
      expect(screen.queryByRole('textbox')).toBeNull();

      fireEvent.doubleClick(document.querySelector('.preview-card') as Element);
      expect(onViewChange).toHaveBeenCalledWith('t', 'input');
      expect(onEditingChange).toHaveBeenCalledWith('t', true);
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

describe('toasts', () => {
  it('keeps error toasts until dismissed and announces them as alerts', () => {
    vi.useFakeTimers();
    try {
      const onDismiss = vi.fn();
      render(
        <ToastStack
          toasts={[{ id: 'e', message: 'Execution failed', tone: 'error' }]}
          onDismiss={onDismiss}
        />,
      );
      expect(screen.getByRole('alert').textContent).toContain('Execution failed');
      vi.advanceTimersByTime(10_000);
      expect(onDismiss).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-dismisses informational toasts', () => {
    vi.useFakeTimers();
    try {
      const onDismiss = vi.fn();
      render(
        <ToastStack toasts={[{ id: 'i', message: 'Saved', tone: 'info' }]} onDismiss={onDismiss} />,
      );
      vi.advanceTimersByTime(6000);
      expect(onDismiss).toHaveBeenCalledWith('i');
    } finally {
      vi.useRealTimers();
    }
  });
});
