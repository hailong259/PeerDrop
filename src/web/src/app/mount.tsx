import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from './App';
import {
  DEFAULT_LOCALE,
  ensureLocale,
  fallbackToDefaultLocale,
  getLocale,
  setLocale
} from '../i18n';
import { I18nProvider } from '../i18n/I18nContext';
import { ErrorBoundary, SectionErrorBoundary } from '../shared/ErrorBoundary';

export const LOCALE_LOAD_TIMEOUT_MS = 1500;

export async function mountApp(container: HTMLElement): Promise<Root> {
  const initialLocale = getLocale();
  if (initialLocale !== DEFAULT_LOCALE) {
    let settled = false;
    const localePromise = ensureLocale(initialLocale)
      .then(() => {
        if (settled) {
          setLocale(initialLocale);
        }
        settled = true;
      })
      .catch(err => {
        settled = true;
        console.warn(
          `Failed to load locale "${initialLocale}", falling back to "${DEFAULT_LOCALE}".`,
          err
        );
        fallbackToDefaultLocale();
      });

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<void>(resolve => {
      timeoutId = setTimeout(() => {
        if (!settled) {
          settled = true;
          fallbackToDefaultLocale();
        }
        resolve();
      }, LOCALE_LOAD_TIMEOUT_MS);
    });

    await Promise.race([localePromise, timeoutPromise]);
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }

  const root = createRoot(container);
  root.render(
    <React.StrictMode>
      <ErrorBoundary sectionName="app" variant="root" onReset={() => window.location.reload()}>
        <I18nProvider>
          <SectionErrorBoundary
            sectionName="root"
            variant="root"
            onReset={() => window.location.reload()}
          >
            <App />
          </SectionErrorBoundary>
        </I18nProvider>
      </ErrorBoundary>
    </React.StrictMode>
  );
  return root;
}
