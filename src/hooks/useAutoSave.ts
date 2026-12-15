import { useEffect, useRef } from 'react';
import { serializeDocument } from '../lib/document';
import { isDiskConflict, writeDocumentText } from '../lib/documentIO';
import type { TauDocument } from '../types';

interface AutoSaveOptions {
  enabled: boolean;
  /** False in the browser build, where there is no file to write. */
  available: boolean;
  path: string;
  dirty: boolean;
  busy: boolean;
  document: TauDocument;
  onSaved: () => void;
  onError: (message: string) => void;
}

const DEBOUNCE_MS = 1500;

/**
 * Debounced autosave to the open notebook file. The Rust side writes
 * atomically and refuses to overwrite an external edit, and `onSaved` only
 * fires when the file on disk matches the current document (so edits made
 * during the write stay dirty).
 */
export function useAutoSave({
  enabled,
  available,
  path,
  dirty,
  busy,
  document,
  onSaved,
  onError,
}: AutoSaveOptions): void {
  const documentRef = useRef(document);
  documentRef.current = document;
  const errorReported = useRef(false);
  // A guarded write that failed because the file changed on disk cannot
  // succeed by retrying: pause until the path changes (Save As / reopen) so
  // autosave does not hammer the same conflict on every keystroke.
  const conflictBlocked = useRef(false);

  // Reset during render rather than in an effect: the block belongs to a path,
  // and an effect would leave one render of stale state.
  const lastPath = useRef(path);
  if (lastPath.current !== path) {
    lastPath.current = path;
    conflictBlocked.current = false;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: `document` is read through documentRef; the dependency restarts the debounce on every edit.
  useEffect(() => {
    if (!enabled || !available || !path || !dirty || busy || conflictBlocked.current) return;
    const timer = window.setTimeout(() => {
      const contents = JSON.stringify(serializeDocument(documentRef.current), null, 2);
      void (async () => {
        try {
          await writeDocumentText(path, contents, { guard: true });
          if (JSON.stringify(serializeDocument(documentRef.current), null, 2) === contents) {
            onSaved();
          }
          errorReported.current = false;
        } catch (error) {
          if (isDiskConflict(error)) conflictBlocked.current = true;
          if (!errorReported.current) {
            errorReported.current = true;
            onError(String(error));
          }
        }
      })();
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [available, busy, dirty, document, enabled, onError, onSaved, path]);
}
