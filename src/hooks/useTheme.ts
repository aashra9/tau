import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { applyTheme, loadTheme, saveTheme, type Theme } from '../lib/theme';

/** Theme state, persisted and applied to the document root. */
export function useTheme(): [Theme, Dispatch<SetStateAction<Theme>>] {
  const [theme, setTheme] = useState<Theme>(loadTheme);

  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

  return [theme, setTheme];
}
