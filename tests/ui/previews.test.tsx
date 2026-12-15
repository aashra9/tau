import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LatexPreview, MarkdownPreview } from '../../src/components/Previews';

describe('markdown preview', () => {
  it('never injects raw HTML', () => {
    render(<MarkdownPreview source={'<img src=x onerror="alert(1)"> <b>bold?</b>'} />);
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText(/<b>bold\?<\/b>/)).toBeTruthy();
  });

  it('renders inline and display math', () => {
    render(<MarkdownPreview source={'Euler: $e^{i\\pi} + 1 = 0$\n\n\\[a^2 + b^2 = c^2\\]'} />);
    expect(document.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
    expect(document.querySelector('.math-block')).toBeTruthy();
  });

  it('renders fenced code, lists, and blockquotes', () => {
    render(
      <MarkdownPreview
        source={'# Title\n\n- one\n- two\n\n> quoted\n\n```lean\nexample : 1 = 1 := rfl\n```'}
      />,
    );
    expect(screen.getByText('one')).toBeTruthy();
    expect(screen.getByText('quoted')).toBeTruthy();
    expect(document.querySelector('pre.md-code code')?.textContent).toContain('example');
  });
});

describe('latex preview', () => {
  it('renders display math blocks', () => {
    render(<LatexPreview source={'\\[x^2\\]'} />);
    expect(document.querySelector('.math-block .katex')).toBeTruthy();
  });
});
