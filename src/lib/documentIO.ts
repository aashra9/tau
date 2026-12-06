import { invoke } from '@tauri-apps/api/core';

export interface FileStamp {
  /** Modification time in nanoseconds since the Unix epoch, as a decimal string. */
  modified: string;
  size: number;
}

/**
 * The last disk fingerprint observed for each path. Updated on every read and
 * write so a guarded save can tell our own writes apart from external edits.
 */
const known = new Map<string, FileStamp>();

function rememberStamp(path: string, stamp: FileStamp | null | undefined): void {
  if (stamp) known.set(path, stamp);
  else known.delete(path);
}

/** The fingerprint last observed for a path, or `undefined` if unknown. */
export function knownDocumentStamp(path: string): FileStamp | undefined {
  return known.get(path);
}

/** Re-seed a path's fingerprint, e.g. when restoring a draft. */
export function restoreDocumentStamp(
  path: string,
  stamp: FileStamp | null | undefined,
): void {
  rememberStamp(path, stamp);
}

/** Read a notebook and remember the fingerprint it was read at. */
export async function readDocumentText(path: string): Promise<string> {
  const snapshot = await invoke<{ text: string; stamp: FileStamp | null }>('read_document', {
    path,
  });
  rememberStamp(path, snapshot.stamp);
  return snapshot.text;
}

interface WriteOptions {
  /**
   * Refuse to overwrite a file that changed since we last read or wrote it.
   * Only enforced when a prior fingerprint is known; a brand-new path is
   * written unchecked so an explicit Save As still works.
   */
  guard?: boolean;
}

/** Write a notebook atomically and remember the new disk fingerprint. */
export async function writeDocumentText(
  path: string,
  contents: string,
  { guard = false }: WriteOptions = {},
): Promise<void> {
  const expected = guard ? known.get(path) : undefined;
  const stamp = await invoke<FileStamp | null>('write_document', {
    path,
    contents,
    guard: guard && expected !== undefined,
    expected: expected ?? null,
  });
  rememberStamp(path, stamp);
}

/** True when an error is the "file changed on disk" conflict from the writer. */
export function isDiskConflict(error: unknown): boolean {
  return String(error).includes('changed on disk');
}
