import { STORAGE_KEYS } from './storageKeys';

export interface RecentDocument {
  path: string;
  title: string;
  openedAt: number;
}

export const MAX_RECENT_DOCUMENTS = 5;

function basename(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** Keep only well-formed entries, newest first, one per path. */
export function parseRecentDocuments(raw: unknown): RecentDocument[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const entries: RecentDocument[] = [];
  for (const value of raw) {
    if (!value || typeof value !== 'object') continue;
    const record = value as Record<string, unknown>;
    if (typeof record.path !== 'string' || !record.path.trim()) continue;
    const path = record.path.trim();
    if (seen.has(path)) continue;
    seen.add(path);
    entries.push({
      path,
      title:
        typeof record.title === 'string' && record.title.trim()
          ? record.title
          : basename(path),
      openedAt:
        typeof record.openedAt === 'number' && Number.isFinite(record.openedAt)
          ? record.openedAt
          : 0,
    });
  }
  return entries.sort((a, b) => b.openedAt - a.openedAt).slice(0, MAX_RECENT_DOCUMENTS);
}

/** Move a document to the front of the list, dropping any older entry for it. */
export function addRecentDocument(
  list: readonly RecentDocument[],
  entry: RecentDocument,
): RecentDocument[] {
  return [entry, ...list.filter((item) => item.path !== entry.path)].slice(
    0,
    MAX_RECENT_DOCUMENTS,
  );
}

export function removeRecentDocument(
  list: readonly RecentDocument[],
  path: string,
): RecentDocument[] {
  return list.filter((item) => item.path !== path);
}

export function loadRecentDocuments(): RecentDocument[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.recentDocuments);
    return stored ? parseRecentDocuments(JSON.parse(stored)) : [];
  } catch {
    return [];
  }
}

export function saveRecentDocuments(list: readonly RecentDocument[]): void {
  try {
    localStorage.setItem(STORAGE_KEYS.recentDocuments, JSON.stringify(list));
  } catch {
    // Recents are a convenience; ignore storage failures.
  }
}
