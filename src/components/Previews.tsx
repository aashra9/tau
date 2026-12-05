import { createElement, type ReactNode } from 'react';
import katex from 'katex';

const INLINE_PATTERN =
  /(\$[^$\n]+?\$|\\\([\s\S]+?\\\)|`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_)/g;

const DISPLAY_PATTERN = /(\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$)/g;

function renderMath(tex: string, displayMode: boolean): ReactNode {
  try {
    return (
      <span
        className={displayMode ? 'math-render display' : 'math-render'}
        dangerouslySetInnerHTML={{
          __html: katex.renderToString(tex, {
            displayMode,
            throwOnError: false,
            strict: 'ignore',
            trust: false,
          }),
        }}
      />
    );
  } catch {
    return <code>{tex}</code>;
  }
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIndex = 0;

  for (const match of text.matchAll(INLINE_PATTERN)) {
    const value = match[0];
    const start = match.index ?? 0;
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }

    const key = `${keyPrefix}-${tokenIndex}`;
    if (value.startsWith('$') && !value.startsWith('$$')) {
      nodes.push(<span key={key}>{renderMath(value.slice(1, -1), false)}</span>);
    } else if (value.startsWith('\\(')) {
      nodes.push(<span key={key}>{renderMath(value.slice(2, -2), false)}</span>);
    } else if (value.startsWith('`')) {
      nodes.push(<code key={key}>{value.slice(1, -1)}</code>);
    } else if (value.startsWith('**') || value.startsWith('__')) {
      nodes.push(<strong key={key}>{renderInline(value.slice(2, -2), key)}</strong>);
    } else {
      nodes.push(<em key={key}>{renderInline(value.slice(1, -1), key)}</em>);
    }

    lastIndex = start + value.length;
    tokenIndex += 1;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

/** Render a LaTeX cell, treating `\[...\]` / `$$...$$` as display math. */
export function LatexPreview({ source }: { source: string }) {
  return (
    <>
      {source.split(DISPLAY_PATTERN).map((part, index) => {
        if (part.startsWith('\\[') || part.startsWith('$$')) {
          return (
            <div key={index} className="math-block">
              {renderMath(part.slice(2, -2), true)}
            </div>
          );
        }
        return <span key={index}>{renderInline(part, `latex-${index}`)}</span>;
      })}
    </>
  );
}

function isBlockStart(line: string): boolean {
  return (
    /^\s*```/.test(line) ||
    /^#{1,6}\s+/.test(line) ||
    /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line) ||
    /^\s*>\s?/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+\.\s+/.test(line) ||
    /^\s*(?:\$\$|\\\[)/.test(line)
  );
}

/** Render the small, safe Markdown subset Tau supports. Raw HTML is never injected. */
export function MarkdownPreview({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  let key = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const opener = trimmed.startsWith('$$') ? '$$' : '\\[';
      const closer = opener === '$$' ? '$$' : '\\]';
      const collected = [line];
      let closed = trimmed.slice(opener.length).includes(closer);
      index += 1;
      while (!closed && index < lines.length) {
        collected.push(lines[index]);
        if (lines[index].includes(closer)) closed = true;
        index += 1;
      }
      const joined = collected.join('\n');
      const start = joined.indexOf(opener) + opener.length;
      const end = joined.lastIndexOf(closer);
      const tex = end > start ? joined.slice(start, end) : joined.slice(start);
      blocks.push(
        <div key={key} className="math-block">
          {renderMath(tex, true)}
        </div>,
      );
      key += 1;
      continue;
    }

    if (/^\s*```/.test(line)) {
      const language = trimmed.slice(3).trim();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(
        <pre key={key} className="md-code" data-language={language || undefined}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      key += 1;
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = Math.min(heading[1].length + 1, 6);
      const Tag = `h${level}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      blocks.push(
        createElement(Tag, { key: key }, renderInline(heading[2], `heading-${key}`)),
      );
      key += 1;
      index += 1;
      continue;
    }

    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(<hr key={key} />);
      key += 1;
      index += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ''));
        index += 1;
      }
      blocks.push(
        <blockquote key={key}>
          {quote.map((entry, entryIndex) => (
            <p key={entryIndex}>{renderInline(entry, `quote-${key}-${entryIndex}`)}</p>
          ))}
        </blockquote>,
      );
      key += 1;
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ''));
        index += 1;
      }
      blocks.push(
        <ul key={key}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, `ul-${key}-${itemIndex}`)}</li>
          ))}
        </ul>,
      );
      key += 1;
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+\.\s+/, ''));
        index += 1;
      }
      blocks.push(
        <ol key={key}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, `ol-${key}-${itemIndex}`)}</li>
          ))}
        </ol>,
      );
      key += 1;
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    blocks.push(
      <p key={key}>{renderInline(paragraph.join(' '), `paragraph-${key}`)}</p>,
    );
    key += 1;
  }

  return <>{blocks}</>;
}
