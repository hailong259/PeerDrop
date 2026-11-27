import { useEffect, useState } from 'react';
import {
  getStoredTheme,
  resolveTheme,
  setStoredTheme,
  type ThemePreference
} from '../../features/theme/theme';

export function useTheme() {
  const [themePref, setThemePref] = useState<ThemePreference>(getStoredTheme);
  const [systemDark, setSystemDark] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, []);

  const activeTheme = resolveTheme(themePref, systemDark);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', activeTheme);
      const themeMeta = document.querySelector('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.setAttribute('content', activeTheme === 'dark' ? '#0b1120' : '#f8fafc');
      }
    }
  }, [activeTheme]);

  const cycleTheme = () => {
    const next: Record<ThemePreference, ThemePreference> = {
      system: 'dark',
      dark: 'light',
      light: 'system'
    };
    const nextPref = next[themePref];
    setThemePref(nextPref);
    setStoredTheme(nextPref);
  };

  return { themePref, activeTheme, cycleTheme };
}
