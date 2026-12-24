import { X } from 'lucide-react';
import { useCallback, useRef } from 'react';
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
      { keys: '⇧↵', label: 'Run or compile the focused cell' },
      { keys: '⌘↵', label: 'Run or compile and advance to next cell' },
      { keys: '⌥↵', label: 'Toggle input and output for the focused cell' },
      { keys: '⌥⌘N', label: 'Add a cell below (same type as last)' },
      { keys: '⇧⌥⌘N', label: 'Add a cell above (same type as last)' },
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
        className="modal shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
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
