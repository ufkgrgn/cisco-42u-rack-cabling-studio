import { useCallback, useEffect, useRef, useState } from 'react';

export type ThemeName = 'dark' | 'light' | 'blueprint' | 'high-contrast';

export const THEME_STORAGE_KEY = 'rack-studio-theme';
export const THEME_ORDER: readonly ThemeName[] = ['dark', 'light', 'blueprint', 'high-contrast'] as const;
const THEME_CHANGE_EVENT = 'rack-studio-theme-change';

export function isValidTheme(value: unknown): value is ThemeName {
  return (
    value === 'dark' ||
    value === 'light' ||
    value === 'blueprint' ||
    value === 'high-contrast'
  );
}

function readStoredTheme(): ThemeName {
  if (typeof window === 'undefined') return 'dark';
  try {
    if (typeof window.localStorage?.getItem !== 'function') return 'dark';
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isValidTheme(stored)) {
      return stored;
    }
  } catch {
    // Ignore storage access failures in restricted environments
  }
  return 'dark';
}

function applyThemeToDocument(theme: ThemeName): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-theme', theme);
  }
}

function persistTheme(theme: ThemeName): void {
  if (typeof window !== 'undefined') {
    try {
      if (typeof window.localStorage?.setItem === 'function') {
        window.localStorage.setItem(THEME_STORAGE_KEY, theme);
      }
    } catch {
      // Ignore storage write failures
    }
  }
}

export interface UseThemeResult {
  theme: ThemeName;
  setTheme: (next: ThemeName) => void;
  cycleTheme: () => ThemeName;
}

export function useTheme(): UseThemeResult {
  const [theme, setThemeState] = useState<ThemeName>(() => readStoredTheme());
  const themeRef = useRef<ThemeName>(theme);
  themeRef.current = theme;

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleThemeEvent = (event: Event) => {
      const custom = event as CustomEvent<ThemeName>;
      if (isValidTheme(custom.detail)) {
        themeRef.current = custom.detail;
        setThemeState(custom.detail);
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY && isValidTheme(event.newValue)) {
        themeRef.current = event.newValue;
        setThemeState(event.newValue);
        applyThemeToDocument(event.newValue);
      }
    };

    window.addEventListener(THEME_CHANGE_EVENT, handleThemeEvent);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, handleThemeEvent);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const setTheme = useCallback((next: ThemeName) => {
    if (!isValidTheme(next)) return;
    themeRef.current = next;
    persistTheme(next);
    applyThemeToDocument(next);
    setThemeState(next);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<ThemeName>(THEME_CHANGE_EVENT, { detail: next }));
    }
  }, []);

  const cycleTheme = useCallback((): ThemeName => {
    const idx = THEME_ORDER.indexOf(themeRef.current);
    const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length] ?? 'dark';
    setTheme(next);
    return next;
  }, [setTheme]);

  return { theme, setTheme, cycleTheme };
}
