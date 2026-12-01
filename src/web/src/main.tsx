import { mountApp } from './app/mount';
import { cleanupLegacyStorage } from './features/storage/legacy-cleanup';

cleanupLegacyStorage();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

void mountApp(rootElement);
