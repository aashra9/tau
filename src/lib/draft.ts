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

/** Guard against a single draft monopolising storage. */
const MAX_DRAFT_CHARS = 64 * 1024 * 1024;

// IndexedDB is asynchronous and has a much larger quota than localStorage, so
// it is the primary store. localStorage remains as a fallback for environments
// where IndexedDB is unavailable (or blocked).
const DB_NAME = 'tau-workspace';
const DB_VERSION = 1;
const STORE_NAME = 'drafts';
const DRAFT_KEY = 'current';

function isFileStamp(value: unknown): value is FileStamp {
  if (!value || typeof value !== 'object') return false;
  const stamp = value as Record<string, unknown>;
  return typeof stamp.modified === 'string' && typeof stamp.size === 'number';
}

/** Validate a stored draft, whether it came from IndexedDB or localStorage. */
function normalizeDraft(raw: unknown): Draft | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as {
    doc?: unknown;
    filePath?: unknown;
    savedAt?: unknown;
    fileStamp?: unknown;
  };
  if (!value.doc) return null;
  try {
    return {
      doc: parseDocument(JSON.stringify(value.doc)),
      filePath: typeof value.filePath === 'string' ? value.filePath : '',
      savedAt: typeof value.savedAt === 'number' ? value.savedAt : Date.now(),
      ...(isFileStamp(value.fileStamp) ? { fileStamp: value.fileStamp } : {}),
    };
  } catch {
    return null;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open draft storage'));
  });
}

async function readIndexedDb(): Promise<unknown> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).get(DRAFT_KEY);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Could not read the draft'));
    });
  } finally {
    database.close();
  }
}

async function writeIndexedDb(draft: Draft): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).put(draft, DRAFT_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Could not save the draft'));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Could not save the draft'));
    });
  } finally {
    database.close();
  }
}

async function deleteIndexedDb(): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).delete(DRAFT_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    });
  } finally {
    database.close();
  }
}

function loadLocalDraft(): Draft | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.draft);
    if (!stored) return null;
    return normalizeDraft(JSON.parse(stored));
  } catch {
    return null;
  }
}

function saveLocalDraft(draft: Draft): boolean {
  try {
    const encoded = JSON.stringify(draft);
    if (encoded.length > MAX_DRAFT_CHARS) return false;
    localStorage.setItem(STORAGE_KEYS.draft, encoded);
    return true;
  } catch {
    // Quota exceeded or storage disabled.
    return false;
  }
}

/** Recover the autosaved draft, if one exists and is still readable. */
export async function loadDraft(): Promise<Draft | null> {
  try {
    const draft = normalizeDraft(await readIndexedDb());
    if (draft) return draft;
  } catch {
    // Fall through to localStorage.
  }
  return loadLocalDraft();
}

/**
 * Persist a draft. Returns false only when the draft could not be stored at
 * all, so the caller can warn instead of silently losing crash recovery.
 */
export async function saveDraft(draft: Draft): Promise<boolean> {
  try {
    await writeIndexedDb(draft);
    // Drop any older localStorage copy so a stale draft cannot win on reload.
    try {
      localStorage.removeItem(STORAGE_KEYS.draft);
    } catch {
      // Ignore storage failures.
    }
    return true;
  } catch {
    return saveLocalDraft(draft);
  }
}

export async function clearDraft(): Promise<void> {
  try {
    await deleteIndexedDb();
  } catch {
    // Ignore storage failures.
  }
  try {
    localStorage.removeItem(STORAGE_KEYS.draft);
  } catch {
    // Ignore storage failures.
  }
}
