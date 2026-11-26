import React, { useState } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { isCurrentInAppBrowser } from './in-app-browser';

export const InAppBrowserBanner: React.FC = () => {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState(false);
  const inApp = isCurrentInAppBrowser();

  if (!inApp || dismissed) return null;

  return (
    <div className="notice in-app-browser-banner" data-testid="in-app-browser-banner">
      <div className="in-app-browser-banner-body">
        <span className="in-app-browser-banner-icon" aria-hidden="true">
          ⚠️
        </span>
        <span className="in-app-browser-banner-text">
          {t.inAppBanner.messagePrefix}
          <strong>{t.inAppBanner.menuHint}</strong> <strong>{t.inAppBanner.openInBrowser}</strong>.
        </span>
      </div>
      <button
        type="button"
        className="in-app-browser-banner-close"
        onClick={() => setDismissed(true)}
        aria-label={t.inAppBanner.closeAria}
      >
        ✕
      </button>
    </div>
  );
};
