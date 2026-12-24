import { STORAGE_KEYS } from './storageKeys';

/** The user's stored choice; `system` follows the operating system. */
export type ThemePreference = 'dark' | 'light' | 'system';
/** The concrete theme applied to the document. */
export type Theme = 'dark' | 'light';

const THEME_KEY = STORAGE_KEYS.theme;
const LIGHT_QUERY = '(prefers-color-scheme: light)';

function systemTheme(): Theme {
  if (typeof window !== 'undefined' && window.matchMedia?.(LIGHT_QUERY).matches) return 'light';
  return 'dark';
}

/** Read the saved preference, defaulting to following the system. */
export function loadThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  } catch {
    // Storage can be unavailable in private modes; follow the system.
  }
  return 'system';
}

/** Resolve a preference to the concrete theme currently in effect. */
export function resolveTheme(preference: ThemePreference): Theme {
  return preference === 'system' ? systemTheme() : preference;
}

/** Subscribe to OS theme changes; returns an unsubscribe function. */
export function watchSystemTheme(onChange: (theme: Theme) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(LIGHT_QUERY);
  const listener = () => onChange(query.matches ? 'light' : 'dark');
  query.addEventListener?.('change', listener);
  return () => query.removeEventListener?.('change', listener);
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

export function saveTheme(preference: ThemePreference): void {
  try {
    localStorage.setItem(THEME_KEY, preference);
  } catch {
    // Theme persistence is a convenience; ignore storage failures.
  }
}
