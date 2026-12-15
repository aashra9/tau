import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import App from '../../src/App';

describe('app', () => {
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
});
