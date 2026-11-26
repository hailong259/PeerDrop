import { en } from './locales/en';
import { vi } from './locales/vi';
import type { Locale, TranslationDictionary } from './types';

export type { Locale, TranslationDictionary } from './types';

export const LOCALE_STORAGE_KEY = 'peerdrop-locale';
export const DEFAULT_LOCALE: Locale = 'en';

const dictionaries: Record<Locale, TranslationDictionary> = { en, vi };
const listeners = new Set<(locale: Locale) => void>();

function readStoredLocale(): Locale {
  if (typeof localStorage === 'undefined') return DEFAULT_LOCALE;
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    return stored === 'vi' || stored === 'en' ? stored : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

let activeLocale: Locale = readStoredLocale();

export function getLocale(): Locale {
  return activeLocale;
}

export function setLocale(next: Locale): void {
  activeLocale = next;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // ignore storage unavailability
    }
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next;
  }
  for (const listener of listeners) {
    listener(next);
  }
}

export function getDictionary(locale: Locale = activeLocale): TranslationDictionary {
  return dictionaries[locale] ?? dictionaries[DEFAULT_LOCALE];
}

export function subscribeLocale(listener: (locale: Locale) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function formatMessage(template: string, values?: Record<string, string | number>): string {
  if (!values) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.hasOwn(values, key) ? String(values[key]) : match
  );
}

export function pluralFileUnit(locale: Locale, count: number): string {
  if (locale === 'vi') return 'file';
  return count === 1 ? 'file' : 'files';
}
