import { useCallback, useEffect, useState } from 'react';

export type CtgTheme = 'dark' | 'light';

const STORAGE_KEY = 'ctg-dashboard-theme';
const DARK_THEME_COLOR = '#06131f';
const LIGHT_THEME_COLOR = '#f4f7fa';

export function readSavedCtgTheme(): CtgTheme {
  try {
    const domTheme = document.documentElement.dataset.theme;
    if (domTheme === 'light' || domTheme === 'dark') return domTheme;
    return window.localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyCtgTheme(theme: CtgTheme, persist = false) {
  const normalized: CtgTheme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = normalized;
  document.documentElement.style.colorScheme = normalized;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', normalized === 'light' ? LIGHT_THEME_COLOR : DARK_THEME_COLOR);
  }

  if (persist) {
    try {
      window.localStorage.setItem(STORAGE_KEY, normalized);
    } catch {
      // Storage indisponível em modo privado
    }
  }

  window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: normalized } }));
}

/** Hook sincronizado com o tema institucional da aplicação ctg_confiabilidade. */
export function useCtgTheme() {
  const [theme, setTheme] = useState<CtgTheme>(() => {
    const initial = readSavedCtgTheme();
    applyCtgTheme(initial, false);
    return initial;
  });

  useEffect(() => {
    const onThemeChange = (event: Event) => {
      const detail = (event as CustomEvent<{ theme?: CtgTheme }>).detail;
      const next: CtgTheme =
        detail?.theme === 'light' || detail?.theme === 'dark'
          ? detail.theme
          : readSavedCtgTheme();
      setTheme(next);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        const next: CtgTheme = event.newValue === 'light' ? 'light' : 'dark';
        applyCtgTheme(next, false);
        setTheme(next);
      }
    };

    window.addEventListener('themechange', onThemeChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('themechange', onThemeChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const toggleTheme = useCallback(() => {
    const next: CtgTheme = theme === 'light' ? 'dark' : 'light';
    applyCtgTheme(next, true);
    setTheme(next);
  }, [theme]);

  return { theme, isDark: theme === 'dark', toggleTheme };
}
