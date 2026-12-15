import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { SearchMatch } from '../lib/search';

interface NotebookSearchProps {
  query: string;
  onQueryChange: (query: string) => void;
  matches: SearchMatch[];
  activeIndex: number;
  onNext: () => void;
  onPrevious: () => void;
  onSelect: (index: number) => void;
  onClose: () => void;
  /** Bumped when ⌘F is pressed while the bar is already open. */
  focusToken: number;
}

const MAX_RESULTS = 60;

export function NotebookSearch({
  query,
  onQueryChange,
  matches,
  activeIndex,
  onNext,
  onPrevious,
  onSelect,
  onClose,
  focusToken,
}: NotebookSearchProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const needleLength = query.trim().length;
  const windowStart = Math.max(
    0,
    Math.min(activeIndex - Math.floor(MAX_RESULTS / 2), matches.length - MAX_RESULTS),
  );
  const visibleMatches = matches
    .slice(windowStart, windowStart + MAX_RESULTS)
    .map((match, offset) => ({ match, index: windowStart + offset }));

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusToken exists to re-focus the input when the user reopens the search.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  return (
    <div className="notebook-search" role="search">
      <div className="notebook-search-row">
        <Search size={14} />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              if (event.shiftKey) {
                onPrevious();
              } else {
                onNext();
              }
            } else if (event.key === 'Escape') {
              onClose();
            }
          }}
          placeholder="Find in sources and outputs…"
          aria-label="Find in notebook"
          aria-activedescendant={matches[activeIndex] ? `search-result-${activeIndex}` : undefined}
          spellCheck={false}
        />
        <button
          type="button"
          className="search-count"
          onClick={onNext}
          disabled={matches.length === 0}
          title="Next match (↵ or ⌘G)"
          aria-label="Next match"
        >
          {query.trim()
            ? `${matches.length === 0 ? 0 : activeIndex + 1} / ${matches.length}`
            : '0 / 0'}
        </button>
        <button
          type="button"
          onClick={onPrevious}
          disabled={matches.length === 0}
          title="Previous match (⇧↵ or ⇧⌘G)"
          aria-label="Previous match"
        >
          <ChevronUp size={14} />
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={matches.length === 0}
          title="Next match (↵ or ⌘G)"
          aria-label="Next match"
        >
          <ChevronDown size={14} />
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Close search (Esc)"
          aria-label="Close search"
        >
          <X size={14} />
        </button>
      </div>

      {query.trim() && (
        <div className="search-results" ref={listRef} role="listbox" aria-label="Search results">
          {matches.length === 0 && (
            <p className="search-empty">No matches in sources or outputs.</p>
          )}
          {visibleMatches.map(({ match, index }) => {
            const before = match.preview.slice(0, match.previewIndex);
            const hit = match.preview.slice(match.previewIndex, match.previewIndex + needleLength);
            const after = match.preview.slice(match.previewIndex + needleLength);
            return (
              <button
                key={`${match.cellId}-${match.field}-${match.index}`}
                id={`search-result-${index}`}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                data-index={index}
                className={`search-result${index === activeIndex ? ' active' : ''}`}
                onClick={() => onSelect(index)}
              >
                <span className="search-result-loc">
                  #{match.cellIndex + 1}
                  <i>{match.field === 'source' ? 'src' : 'out'}</i>
                  <small>{match.line}</small>
                </span>
                <span className="search-result-snippet">
                  {before}
                  <mark>{hit}</mark>
                  {after}
                </span>
              </button>
            );
          })}
          {matches.length > MAX_RESULTS && (
            <p className="search-more">
              Showing {windowStart + 1}–{Math.min(windowStart + MAX_RESULTS, matches.length)} of{' '}
              {matches.length}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
