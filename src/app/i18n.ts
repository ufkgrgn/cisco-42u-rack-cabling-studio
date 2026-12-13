import { useCallback } from 'react';
import { create } from 'zustand';

export type Locale = 'tr' | 'en';

export const LOCALE_STORAGE_KEY = 'rackstudio.locale';

export function readInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'tr';
  try {
    return window.localStorage.getItem(LOCALE_STORAGE_KEY) === 'en' ? 'en' : 'tr';
  } catch {
    return 'tr';
  }
}

function applyDocumentLang(locale: Locale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

interface I18nState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
}

const initialLocale = readInitialLocale();
applyDocumentLang(initialLocale);

export const useI18nStore = create<I18nState>((set, get) => ({
  locale: initialLocale,
  setLocale: (locale: Locale) => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      }
    } catch {
      // Ignore storage failures (private mode / SSR / test quota)
    }
    applyDocumentLang(locale);
    set({ locale });
  },
  toggleLocale: () => {
    const next: Locale = get().locale === 'tr' ? 'en' : 'tr';
    get().setLocale(next);
  },
}));

/**
 * Lightweight TR/EN translator hook for React components.
 */
export function useI18n() {
  const locale = useI18nStore((s) => s.locale);
  const setLocale = useI18nStore((s) => s.setLocale);
  const toggleLocale = useI18nStore((s) => s.toggleLocale);
  const t = useCallback(
    (trText: string, enText: string): string => (locale === 'tr' ? trText : enText),
    [locale]
  );
  return { locale, setLocale, toggleLocale, t };
}

/**
 * Imperative TR/EN translator for event handlers and non-React callbacks.
 */
export function tx(trText: string, enText: string): string {
  return useI18nStore.getState().locale === 'tr' ? trText : enText;
}
