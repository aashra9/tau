import { type Dispatch, type SetStateAction, useEffect, useState } from 'react';
import {
  applyTheme,
  loadThemePreference,
  resolveTheme,
  saveTheme,
  type ThemePreference,
  watchSystemTheme,
} from '../lib/theme';

/** The resolved theme plus the stored preference and its setter. */
export function useTheme(): {
  preference: ThemePreference;
  theme: 'dark' | 'light';
  setPreference: Dispatch<SetStateAction<ThemePreference>>;
} {
  const [preference, setPreference] = useState<ThemePreference>(loadThemePreference);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => resolveTheme(preference));

  // Follow the OS while the preference is `system`.
  useEffect(() => {
    if (preference !== 'system') return;
    setTheme(resolveTheme('system'));
    return watchSystemTheme(setTheme);
  }, [preference]);

  // Re-resolve when the preference changes, and persist it.
  useEffect(() => {
    setTheme(resolveTheme(preference));
    saveTheme(preference);
  }, [preference]);

  // Applying on every resolved value keeps OS-driven changes in sync too.
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  return { preference, theme, setPreference };
}
