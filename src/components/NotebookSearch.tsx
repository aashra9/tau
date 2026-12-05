import { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';

interface NotebookSearchProps {
  query: string;
  onQueryChange: (query: string) => void;
  matchCount: number;
  activeIndex: number;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}

export function NotebookSearch({
  query,
  onQueryChange,
  matchCount,
  activeIndex,
  onNext,
  onPrevious,
  onClose,
}: NotebookSearchProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div className="notebook-search" role="search">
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
        spellCheck={false}
      />
      <span className="search-count">
        {query.trim() ? `${matchCount === 0 ? 0 : activeIndex + 1} / ${matchCount}` : '0 / 0'}
      </span>
      <button
        type="button"
        onClick={onPrevious}
        disabled={matchCount === 0}
        title="Previous match (⇧↵)"
        aria-label="Previous match"
      >
        <ChevronUp size={14} />
      </button>
      <button
        type="button"
        onClick={onNext}
        disabled={matchCount === 0}
        title="Next match (↵)"
        aria-label="Next match"
      >
        <ChevronDown size={14} />
      </button>
      <button type="button" onClick={onClose} title="Close search (Esc)" aria-label="Close search">
        <X size={14} />
      </button>
    </div>
  );
}
