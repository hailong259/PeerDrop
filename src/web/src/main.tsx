import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App';
import { cleanupLegacyStorage } from './features/storage/legacy-cleanup';
import { I18nProvider } from './i18n/I18nContext';

cleanupLegacyStorage();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </React.StrictMode>
);
