import { useEffect, useRef } from 'react';
import { serializeDocument } from '../lib/document';
import { writeDocumentText } from '../lib/documentIO';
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

  useEffect(() => {
    if (!enabled || !available || !path || !dirty || busy) return;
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
