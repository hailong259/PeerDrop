import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ensureLocale,
  formatMessage,
  getDictionary,
  getLocale,
  setLocale as updateGlobalLocale,
  subscribeLocale,
  type Locale,
  type TranslationDictionary
} from './index';

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: TranslationDictionary;
  format: (template: string, values?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  locale: forcedLocale,
  children
}: {
  locale?: Locale;
  children?: ReactNode;
}) {
  const [locale, setLocalState] = useState<Locale>(() => forcedLocale ?? getLocale());
  const [, setVersion] = useState(0);

  useEffect(() => {
    if (forcedLocale) {
      let active = true;
      void ensureLocale(forcedLocale).then(() => {
        if (active) setVersion(v => v + 1);
      });
      return () => {
        active = false;
      };
    }
    return subscribeLocale(next => {
      setLocalState(next);
      setVersion(v => v + 1);
    });
  }, [forcedLocale]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = forcedLocale ?? locale;
    }
  }, [forcedLocale, locale]);

  const effectiveLocale = forcedLocale ?? locale;
  const dictionary = getDictionary(effectiveLocale);
  const value = useMemo<I18nContextValue>(
    () => ({
      locale: effectiveLocale,
      setLocale: next => {
        updateGlobalLocale(next);
        if (next === 'en') {
          setLocalState(next);
        }
      },
      t: dictionary,
      format: formatMessage
    }),
    [effectiveLocale, dictionary]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (context) return context;
  if (import.meta.env.DEV) {
    throw new Error('useI18n must be used within an I18nProvider.');
  }
  const locale = getLocale();
  return {
    locale,
    setLocale: updateGlobalLocale,
    t: getDictionary(locale),
    format: formatMessage
  };
}
