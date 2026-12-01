import { en } from './locales/en';
import type { Locale, TranslationDictionary } from './types';

export type { Locale, TranslationDictionary } from './types';

export const LOCALE_STORAGE_KEY = 'peerdrop-locale';
export const DEFAULT_LOCALE: Locale = 'en';

const dictionaries: Partial<Record<Locale, TranslationDictionary>> = { en };
let pendingViLoad: Promise<TranslationDictionary> | null = null;
const listeners = new Set<(locale: Locale) => void>();
const pluralRulesCache = new Map<string, Intl.PluralRules>();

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

export async function ensureLocale(locale: Locale): Promise<TranslationDictionary> {
  const existing = dictionaries[locale];
  if (existing) return existing;
  if (locale === 'vi') {
    pendingViLoad ??= import('./locales/vi')
      .then(mod => {
        dictionaries.vi = mod.vi;
        return mod.vi;
      })
      .catch(err => {
        pendingViLoad = null;
        throw err;
      });
    return pendingViLoad;
  }
  return en;
}

export function fallbackToDefaultLocale(): void {
  activeLocale = DEFAULT_LOCALE;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = DEFAULT_LOCALE;
  }
  for (const listener of listeners) {
    listener(DEFAULT_LOCALE);
  }
}

function applyLocale(next: Locale): void {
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

export function setLocale(next: Locale): void {
  if (dictionaries[next]) {
    applyLocale(next);
    return;
  }
  void ensureLocale(next)
    .then(() => {
      applyLocale(next);
    })
    .catch(err => {
      console.warn(`Failed to load locale "${next}", keeping "${activeLocale}".`, err);
    });
}

export function getDictionary(locale: Locale = activeLocale): TranslationDictionary {
  return dictionaries[locale] ?? en;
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

function getPluralRules(tag: string): Intl.PluralRules {
  let rules = pluralRulesCache.get(tag);
  if (!rules) {
    rules = new Intl.PluralRules(tag);
    pluralRulesCache.set(tag, rules);
  }
  return rules;
}

export function pluralFileUnit(locale: Locale, count: number): string {
  if (locale === 'vi') return 'file';
  return getPluralRules('en-US').select(count) === 'one' ? 'file' : 'files';
}
