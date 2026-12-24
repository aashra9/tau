import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ onCloseRequested: vi.fn(async () => () => {}) }),
}));

let App: () => JSX.Element;

describe('app', () => {
  beforeAll(async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
    App = (await import('../../src/App')).default;
  });

  it('loads the example notebook and renders its cells', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example notebook/i }));
    expect(await screen.findByText('A mathematical workspace')).toBeTruthy();
  });

  it('adds a cell and undoes it', async () => {
    render(<App />);
    const before = document.querySelectorAll('.cell-slot').length;
    fireEvent.click(screen.getAllByRole('button', { name: /^Add cell$/i })[0]);
    expect(document.querySelectorAll('.cell-slot').length).toBe(before + 1);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(document.querySelectorAll('.cell-slot').length).toBe(before);
  });

  it('adds a cell below with Alt+Cmd+N and remembers the last cell kind', () => {
    render(<App />);
    const before = document.querySelectorAll('.cell-slot').length;
    fireEvent.keyDown(window, { key: 'n', altKey: true, metaKey: true });
    expect(document.querySelectorAll('.cell-slot').length).toBe(before + 1);
    expect(JSON.parse(localStorage.getItem('tau.last-cell-kind') ?? 'null')).toBe('text');

    // Switch the focused cell to Lean, then add another with the shortcut.
    fireEvent.click(screen.getAllByTitle('Change cell type')[0]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Lean 4/i }));
    expect(JSON.parse(localStorage.getItem('tau.last-cell-kind') ?? 'null')).toBe('lean');

    fireEvent.keyDown(window, { key: 'n', altKey: true, metaKey: true });
    expect(document.querySelectorAll('.cell-slot').length).toBe(before + 2);
    expect(JSON.parse(localStorage.getItem('tau.last-cell-kind') ?? 'null')).toBe('lean');
  });

  it('replaces all search matches across sources', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example notebook/i }));
    fireEvent.keyDown(window, { key: 'f', metaKey: true });
    const find = screen.getByPlaceholderText('Find in sources and outputs…');
    fireEvent.change(find, { target: { value: 'matroid' } });
    fireEvent.change(screen.getByLabelText('Replace with'), {
      target: { value: 'xmatroid' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.change(find, { target: { value: 'xmatroid' } });
    expect(screen.queryByText(/No matches in sources or outputs/)).toBeNull();
  });

  it('toggles the focused cell view with Alt+Enter', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example notebook/i }));
    // The first markdown cell defaults to preview/output view.
    const inputToggles = screen.getAllByRole('button', { name: 'Input' });
    fireEvent.click(inputToggles[0]);
    // Editor is now visible.
    expect(document.querySelectorAll('.cm-editor').length).toBeGreaterThan(0);
    // Toggle back to output.
    fireEvent.keyDown(window, { key: 'Enter', altKey: true });
    // No editor for that cell; toggle shows "Input" again.
    expect(screen.getAllByRole('button', { name: 'Input' }).length).toBeGreaterThan(0);
  });

  it('shows a confirmation before restarting the session', async () => {
    render(<App />);
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Restart code session' } });
    fireEvent.click(screen.getByRole('option', { name: /Restart code session/i }));
    expect(await screen.findByText('Restart code session?')).toBeTruthy();
  });
});
