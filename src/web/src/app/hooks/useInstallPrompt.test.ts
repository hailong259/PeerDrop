import React from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import { AppHeader } from '../AppHeader';
import { isStandaloneDisplayMode } from './useInstallPrompt';

describe('PWA install prompt helpers and AppHeader install button', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('detects standalone display mode via matchMedia or navigator.standalone', () => {
    expect(isStandaloneDisplayMode()).toBe(false);

    vi.stubGlobal('window', {
      matchMedia: vi.fn().mockReturnValue({ matches: true }),
      navigator: {}
    });
    expect(isStandaloneDisplayMode()).toBe(true);

    vi.stubGlobal('window', {
      matchMedia: vi.fn().mockReturnValue({ matches: false }),
      navigator: { standalone: true }
    });
    expect(isStandaloneDisplayMode()).toBe(true);
  });

  it('renders install button in AppHeader only when canInstall is true', () => {
    const hiddenHtml = renderToString(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AppHeader, {
          deviceLabel: 'My Device',
          onSaveDeviceLabel: () => {},
          canInstall: false,
          onInstallApp: () => {},
          themePref: 'system',
          onCycleTheme: () => {}
        })
      )
    );
    expect(hiddenHtml).not.toContain('data-testid="install-app-btn"');

    const visibleHtml = renderToString(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AppHeader, {
          deviceLabel: 'My Device',
          onSaveDeviceLabel: () => {},
          canInstall: true,
          onInstallApp: () => {},
          themePref: 'system',
          onCycleTheme: () => {}
        })
      )
    );
    expect(visibleHtml).toContain('data-testid="install-app-btn"');
    expect(visibleHtml).toContain('Install app');
    expect(visibleHtml).toContain(
      'points="34.5,9 15.5,34.5 31.4,34.5 28.8,55 48.6,28.2 32.6,28.2"'
    );
    expect(visibleHtml).toContain(
      'points="34.5,9 15.5,34.5 31.4,34.5 28.8,55 48.6,28.2 32.6,28.2"'
    );
  });
});
