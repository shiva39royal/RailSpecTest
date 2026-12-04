import { useEffect } from 'react';

export type ThemeMode = 'light';

/**
 * Enforces Daylight Frost theme across X-Tractor and clears any legacy dark class.
 */
export function useTheme() {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('dark');
    root.setAttribute('data-theme', 'light');
    try {
      localStorage.setItem('xtractor_theme_v1', 'light');
    } catch {
      // ignore
    }
  }, []);

  return { theme: 'light' as ThemeMode };
}
