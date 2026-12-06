import { parseDocument } from './document';
import { STORAGE_KEYS } from './storageKeys';
import type { FileStamp } from './documentIO';
import type { TauDocument } from '../types';

export interface Draft {
  doc: TauDocument;
  filePath: string;
  savedAt: number;
  /** Fingerprint of the file when the draft was captured, for conflict detection. */
  fileStamp?: FileStamp | null;
}

function isFileStamp(value: unknown): value is FileStamp {
  if (!value || typeof value !== 'object') return false;
  const stamp = value as Record<string, unknown>;
  return typeof stamp.modified === 'string' && typeof stamp.size === 'number';
}

/** Recover the autosaved draft, if one exists and is still readable. */
export function loadDraft(): Draft | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.draft);
    if (!stored) return null;
    const raw = JSON.parse(stored) as {
      doc?: unknown;
      filePath?: unknown;
      savedAt?: unknown;
      fileStamp?: unknown;
    };
    if (!raw.doc) return null;
    return {
      doc: parseDocument(JSON.stringify(raw.doc)),
      filePath: typeof raw.filePath === 'string' ? raw.filePath : '',
      savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : Date.now(),
      ...(isFileStamp(raw.fileStamp) ? { fileStamp: raw.fileStamp } : {}),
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
