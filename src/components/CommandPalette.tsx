import {
  BookOpen,
  CornerDownLeft,
  Eye,
  FileText,
  Hash,
  History,
  Keyboard,
  Search,
  Settings2,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useModalFocus } from '../lib/modalFocus';
import { loadPreference, savePreference } from '../lib/preferences';
import { STORAGE_KEYS } from '../lib/storageKeys';

export interface CommandAction {
  id: string;
  label: string;
  group?: string;
  hint?: string;
  keywords?: string;
  icon?: ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  actions: CommandAction[];
  onClose: () => void;
}

const RECENT_KEY = STORAGE_KEYS.recentCommands;
const MAX_RECENTS = 5;

const GROUP_ICONS: Record<string, ReactNode> = {
  Notebook: <BookOpen size={13} />,
  Document: <FileText size={13} />,
  View: <Eye size={13} />,
  Workspace: <Settings2 size={13} />,
  Cells: <Hash size={13} />,
  Help: <Keyboard size={13} />,
  Recent: <History size={13} />,
};

type PaletteEntry = { header: string } | { action: CommandAction };

function loadRecentIds(): string[] {
  const stored = loadPreference<unknown>(RECENT_KEY, []);
  return Array.isArray(stored)
    ? stored.filter((value): value is string => typeof value === 'string').slice(0, MAX_RECENTS)
    : [];
}

/** Lower is better; -1 means the action does not match. */
function scoreAction(action: CommandAction, needle: string): number {
  const label = action.label.toLowerCase();
  if (label === needle) return 0;
  if (label.startsWith(needle)) return 1;
  if (new RegExp(`(^|[\\s·:/-])${escapeRegExp(needle)}`).test(label)) return 2;
  if (label.includes(needle)) return 3;
  const haystack = `${action.group ?? ''} ${action.keywords ?? ''}`.toLowerCase();
  if (haystack.includes(needle)) return 4;
  return -1;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function Highlight({ text, needle }: { text: string; needle: string }) {
  const index = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="command-mark">{text.slice(index, index + needle.length)}</mark>
      {text.slice(index + needle.length)}
    </>
  );
}

export function CommandPalette({ actions, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(loadRecentIds);
  const dialogRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => onClose(), [onClose]);
  useModalFocus(dialogRef, close);

  const needle = query.trim().toLowerCase();

  const entries = useMemo<PaletteEntry[]>(() => {
    if (!needle) {
      const byId = new Map(actions.map((action) => [action.id, action]));
      const recentActions = recentIds
        .map((id) => byId.get(id))
        .filter((action): action is CommandAction => Boolean(action));
      const recentSet = new Set(recentActions.map((action) => action.id));
      const rest = actions.filter((action) => !recentSet.has(action.id));

      const result: PaletteEntry[] = [];
      if (recentActions.length > 0) {
        result.push({ header: 'Recent' });
        for (const action of recentActions) result.push({ action });
      }
      let lastGroup: string | undefined;
      for (const action of rest) {
        const group = action.group ?? 'Commands';
        if (group !== lastGroup) {
          result.push({ header: group });
          lastGroup = group;
        }
        result.push({ action });
      }
      return result;
    }

    return actions
      .map((action, order) => ({ action, order, score: scoreAction(action, needle) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => a.score - b.score || a.order - b.order)
      .map((entry) => ({ action: entry.action }));
  }, [actions, needle, recentIds]);

  const flatActions = useMemo(
    () => entries.flatMap((entry) => ('action' in entry ? [entry.action] : [])),
    [entries],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: the highlight resets whenever the query changes.
  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    setActive((index) => Math.min(index, Math.max(flatActions.length - 1, 0)));
  }, [flatActions.length]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `entries` is a trigger; the list may change while `active` stays put.
  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [active, entries]);

  const run = (action: CommandAction | undefined) => {
    if (!action) return;
    const next = [action.id, ...recentIds.filter((id) => id !== action.id)].slice(0, MAX_RECENTS);
    setRecentIds(next);
    savePreference(RECENT_KEY, next);
    onClose();
    action.run();
  };

  const move = (direction: -1 | 1) => {
    if (flatActions.length === 0) return;
    setActive((index) => Math.min(Math.max(index + direction, 0), flatActions.length - 1));
  };

  let itemIndex = 0;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside is a pointer convenience; the dialog is fully keyboard accessible.
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog via useModalFocus.
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        className="modal command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
      >
        <div className="command-input">
          <Search size={15} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            role="combobox"
            aria-controls="command-list"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-activedescendant={flatActions.length > 0 ? `command-option-${active}` : undefined}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                move(1);
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                move(-1);
              } else if (event.key === 'Enter') {
                event.preventDefault();
                run(flatActions[active]);
              }
            }}
            placeholder="Type a command or cell name…"
            aria-label="Search commands"
            spellCheck={false}
          />
          <kbd>esc</kbd>
        </div>

        <div
          className="command-list"
          id="command-list"
          ref={listRef}
          role="listbox"
          aria-label="Commands"
        >
          {flatActions.length === 0 && <p className="command-empty">No matching commands.</p>}
          {entries.map((entry, entryIndex) => {
            if ('header' in entry) {
              return (
                <div className="command-section" key={`header-${entry.header}-${entryIndex}`}>
                  {entry.header}
                </div>
              );
            }
            const index = itemIndex;
            itemIndex += 1;
            const action = entry.action;
            return (
              <button
                key={action.id}
                id={`command-option-${index}`}
                type="button"
                role="option"
                aria-selected={index === active}
                data-index={index}
                className={`command-item${index === active ? ' active' : ''}`}
                onPointerMove={() => setActive(index)}
                onClick={() => run(action)}
              >
                <span className="command-icon">
                  {action.icon ?? GROUP_ICONS[action.group ?? ''] ?? <Hash size={13} />}
                </span>
                <span className="command-label">
                  <Highlight text={action.label} needle={needle} />
                </span>
                {needle && action.group && <span className="command-group">{action.group}</span>}
                {action.hint && <kbd>{action.hint}</kbd>}
                {index === active && <CornerDownLeft size={12} className="command-enter" />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
