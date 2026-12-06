import { useCallback, useRef } from 'react';
import { X } from 'lucide-react';
import { useModalFocus } from '../lib/modalFocus';

interface ShortcutGroup {
  title: string;
  items: ReadonlyArray<{ keys: string; label: string }>;
}

const GROUPS: ReadonlyArray<ShortcutGroup> = [
  {
    title: 'General',
    items: [
      { keys: '⌘K', label: 'Command palette' },
      { keys: '⌘F', label: 'Find in notebook' },
      { keys: '⌘G / ⇧⌘G', label: 'Next or previous match' },
      { keys: '⌘S', label: 'Save notebook' },
      { keys: '⇧⌘S', label: 'Save notebook as' },
      { keys: '⌘O', label: 'Open notebook' },
      { keys: '⌘P', label: 'Print / Save as PDF' },
      { keys: '?', label: 'Show this shortcut sheet' },
      { keys: 'Esc', label: 'Close dialog or search' },
    ],
  },
  {
    title: 'Notebook',
    items: [
      { keys: '⇧↵ / ⌘↵', label: 'Run or compile the focused cell' },
      { keys: 'Tab / ⇧Tab', label: 'Indent or outdent in the editor' },
      { keys: '⌘B / ⌘I', label: 'Bold or italic in Markdown' },
      { keys: '⌘Z', label: 'Undo structural change' },
      { keys: '⇧⌘Z', label: 'Redo' },
      { keys: '⇧⌘D', label: 'Duplicate focused cell' },
      { keys: '⌥⌘↑ / ↓', label: 'Move focused cell up or down' },
      { keys: '⌥⌘K / J', label: 'Focus previous or next cell' },
      { keys: 'Drag ⠿', label: 'Reorder a cell with the mouse' },
      { keys: 'Hold header', label: 'Press and hold, then drag to reorder' },
      { keys: '↑ / ↓', label: 'Move a focused cell (on the grip handle)' },
    ],
  },
  {
    title: 'Pickers and menus',
    items: [
      { keys: '↑ / ↓', label: 'Move through options' },
      { keys: '↵', label: 'Choose the highlighted option' },
      { keys: 'Esc', label: 'Close without choosing' },
    ],
  },
];

export function ShortcutCheatSheet({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => onClose(), [onClose]);
  useModalFocus(dialogRef, close);

  return (
    <div className="modal-backdrop" onClick={close}>
      <div
        ref={dialogRef}
        className="modal shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-title">
          <div>
            <h2 id="shortcuts-title">Keyboard shortcuts</h2>
            <p>Work through a notebook without leaving the keyboard.</p>
          </div>
          <button
            type="button"
            className="icon-only"
            onClick={close}
            aria-label="Close shortcut sheet"
          >
            <X size={17} />
          </button>
        </div>

        <div className="shortcut-groups">
          {GROUPS.map((group) => (
            <section key={group.title} className="shortcut-group">
              <h3>{group.title}</h3>
              {group.items.map((item) => (
                <div key={item.keys} className="shortcut-row">
                  <span>{item.label}</span>
                  <kbd>{item.keys}</kbd>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
