import { useCallback, useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { CellKind } from '../types';
import { CELL_LABELS } from '../lib/document';
import { loadPreference, savePreference } from '../lib/preferences';
import { STORAGE_KEYS } from '../lib/storageKeys';
import { useModalFocus } from '../lib/modalFocus';
import { CellIcon } from './CellIcon';

interface AddCellModalProps {
  onPick: (kind: CellKind) => void;
  onClose: () => void;
}

const LAST_KIND_KEY = STORAGE_KEYS.lastCellKind;

const OPTIONS: ReadonlyArray<{ kind: CellKind; description: string; keywords: string }> = [
  { kind: 'text', description: 'Plain notes without rendering', keywords: 'plain note' },
  { kind: 'markdown', description: 'Prose, lists, code and inline math', keywords: 'md prose' },
  { kind: 'latex', description: 'Rendered LaTeX and display math', keywords: 'tex math' },
  { kind: 'sage', description: 'Run SageMath locally', keywords: 'sage math python' },
  { kind: 'python', description: 'Run Python 3 locally', keywords: 'py code' },
  { kind: 'macaulay2', description: 'Run Macaulay2 locally', keywords: 'm2 algebra ideal groebner' },
  { kind: 'polymake', description: 'Run Polymake locally', keywords: 'polytope combinatorics perl' },
  { kind: 'oscar', description: 'Run Oscar (Julia) locally', keywords: 'julia cas algebra' },
  { kind: 'z3', description: 'Solve SMT-LIB2 with Z3 locally', keywords: 'smt solver theorem prover' },
  { kind: 'lean', description: 'Check Lean 4 proofs locally', keywords: 'proof theorem' },
];

export function AddCellModal({ onPick, onClose }: AddCellModalProps) {
  const [query, setQuery] = useState('');
  const [lastKind] = useState<CellKind | null>(() =>
    loadPreference<CellKind | null>(LAST_KIND_KEY, null),
  );
  const [active, setActive] = useState(() => {
    const index = OPTIONS.findIndex((option) => option.kind === lastKind);
    return index >= 0 ? index : 0;
  });
  const dialogRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const previousQuery = useRef(query);
  const close = useCallback(() => onClose(), [onClose]);
  useModalFocus(dialogRef, close);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? OPTIONS.filter((option) =>
        `${CELL_LABELS[option.kind]} ${option.description} ${option.keywords}`
          .toLowerCase()
          .includes(needle),
      )
    : OPTIONS;

  const pick = (kind: CellKind) => {
    savePreference(LAST_KIND_KEY, kind);
    onPick(kind);
  };

  useEffect(() => {
    if (previousQuery.current !== query) setActive(0);
    previousQuery.current = query;
  }, [query]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  return (
    <div className="modal-backdrop" onClick={close}>
      <div
        ref={dialogRef}
        className="modal add-cell-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-cell-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-title">
          <div>
            <h2 id="add-cell-title">Add a cell</h2>
            <p>Choose the kind of cell to insert into the notebook.</p>
          </div>
          <button
            type="button"
            className="icon-only"
            onClick={close}
            aria-label="Close add cell dialog"
          >
            <X size={17} />
          </button>
        </div>

        <div className="picker-search">
          <Search size={14} />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActive((index) => Math.min(index + 1, filtered.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActive((index) => Math.max(index - 1, 0));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                if (filtered[active]) pick(filtered[active].kind);
              }
            }}
            placeholder="Filter cell types…"
            aria-label="Filter cell types"
            aria-activedescendant={filtered[active] ? `picker-${filtered[active].kind}` : undefined}
            spellCheck={false}
          />
        </div>

        <div className="cell-picker" role="listbox" aria-label="Cell types" ref={listRef}>
          {filtered.length === 0 && <p className="command-empty">No matching cell types.</p>}
          {filtered.map(({ kind, description }, index) => (
            <button
              key={kind}
              id={`picker-${kind}`}
              type="button"
              role="option"
              aria-selected={index === active}
              data-index={index}
              className={`cell-picker-option${index === active ? ' active' : ''}`}
              onPointerMove={() => setActive(index)}
              onClick={() => pick(kind)}
            >
              <span className={`kind-icon ${kind}`}>
                <CellIcon kind={kind} size={15} />
              </span>
              <span className="cell-picker-text">
                <b>
                  {CELL_LABELS[kind]}
                  {kind === lastKind && <span className="last-used">last used</span>}
                </b>
                <small>{description}</small>
              </span>
            </button>
          ))}
        </div>
        <p className="picker-hint">
          <kbd>↑↓</kbd> choose · <kbd>↵</kbd> add · <kbd>esc</kbd> close · change the type later
          from the cell header
        </p>
      </div>
    </div>
  );
}
