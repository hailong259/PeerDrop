import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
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

  useEffect(() => {
    if (forcedLocale) return;
    return subscribeLocale(setLocalState);
  }, [forcedLocale]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = forcedLocale ?? locale;
    }
  }, [forcedLocale, locale]);

  const effectiveLocale = forcedLocale ?? locale;
  const value = useMemo<I18nContextValue>(
    () => ({
      locale: effectiveLocale,
      setLocale: next => {
        updateGlobalLocale(next);
        setLocalState(next);
      },
      t: getDictionary(effectiveLocale),
      format: formatMessage
    }),
    [effectiveLocale]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (context) return context;
  const locale = getLocale();
  return {
    locale,
    setLocale: updateGlobalLocale,
    t: getDictionary(locale),
    format: formatMessage
  };
}
