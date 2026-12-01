import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App';
import { cleanupLegacyStorage } from './features/storage/legacy-cleanup';
import { DEFAULT_LOCALE, ensureLocale, getLocale } from './i18n';
import { I18nProvider } from './i18n/I18nContext';
import { ErrorBoundary, SectionErrorBoundary } from './shared/ErrorBoundary';

cleanupLegacyStorage();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

async function mountApp(container: HTMLElement) {
  const initialLocale = getLocale();
  if (initialLocale !== DEFAULT_LOCALE) {
    await ensureLocale(initialLocale);
  }

  createRoot(container).render(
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
}

void mountApp(rootElement);
