import { parseDocument } from './document';
import { STORAGE_KEYS } from './storageKeys';
import type { TauDocument } from '../types';

export interface Draft {
  doc: TauDocument;
  filePath: string;
  savedAt: number;
}

/** Recover the autosaved draft, if one exists and is still readable. */
export function loadDraft(): Draft | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.draft);
    if (!stored) return null;
    const raw = JSON.parse(stored) as { doc?: unknown; filePath?: unknown; savedAt?: unknown };
    if (!raw.doc) return null;
    return {
      doc: parseDocument(JSON.stringify(raw.doc)),
      filePath: typeof raw.filePath === 'string' ? raw.filePath : '',
      savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveDraft(draft: Draft): void {
  try {
    localStorage.setItem(STORAGE_KEYS.draft, JSON.stringify(draft));
  } catch {
    // Draft recovery is best effort; large documents can exceed the quota.
  }
}

export function clearDraft(): void {
  try {
    localStorage.removeItem(STORAGE_KEYS.draft);
  } catch {
    // Ignore storage failures.
  }
}
