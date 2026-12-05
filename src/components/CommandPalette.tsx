import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { useModalFocus } from '../lib/modalFocus';

export interface CommandAction {
  id: string;
  label: string;
  group?: string;
  hint?: string;
  keywords?: string;
  run: () => void;
}

interface CommandPaletteProps {
  actions: CommandAction[];
  onClose: () => void;
}

export function CommandPalette({ actions, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => onClose(), [onClose]);
  useModalFocus(dialogRef, close);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return actions;
    return actions.filter((action) =>
      `${action.label} ${action.group ?? ''} ${action.keywords ?? ''}`
        .toLowerCase()
        .includes(needle),
    );
  }, [actions, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const run = (action: CommandAction | undefined) => {
    if (!action) return;
    onClose();
    action.run();
  };

  return (
    <div className="modal-backdrop" onClick={close}>
      <div
        ref={dialogRef}
        className="modal command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="command-input">
          <Search size={15} />
          <input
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
                run(filtered[active]);
              }
            }}
            placeholder="Type a command or cell name…"
            aria-label="Search commands"
            spellCheck={false}
          />
          <kbd>esc</kbd>
        </div>

        <div className="command-list" ref={listRef} role="listbox" aria-label="Commands">
          {filtered.length === 0 && <p className="command-empty">No matching commands.</p>}
          {filtered.map((action, index) => (
            <button
              key={action.id}
              type="button"
              role="option"
              aria-selected={index === active}
              data-index={index}
              className={`command-item${index === active ? ' active' : ''}`}
              onPointerMove={() => setActive(index)}
              onClick={() => run(action)}
            >
              <span className="command-label">{action.label}</span>
              {action.group && <span className="command-group">{action.group}</span>}
              {action.hint && <kbd>{action.hint}</kbd>}
              {index === active && <CornerDownLeft size={12} className="command-enter" />}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
