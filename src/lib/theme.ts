import { STORAGE_KEYS } from './storageKeys';

export type Theme = 'dark' | 'light';

const THEME_KEY = STORAGE_KEYS.theme;

/** Read the saved theme, falling back to the operating system preference. */
export function loadTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // Storage can be unavailable in private modes; use the system preference.
  }
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

export function saveTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Theme persistence is a convenience; ignore storage failures.
  }
}
