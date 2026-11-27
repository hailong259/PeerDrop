import { useEffect, useRef, useState } from 'react';
import type { ThemePreference } from '../features/theme/theme';
import { useI18n } from '../i18n/I18nContext';

interface AppHeaderProps {
  deviceLabel: string;
  onSaveDeviceLabel: (label: string) => void;
  canInstall?: boolean;
  onInstallApp?: () => void;
  themePref: ThemePreference;
  onCycleTheme: () => void;
}

export function AppHeader({
  deviceLabel,
  onSaveDeviceLabel,
  canInstall = false,
  onInstallApp,
  themePref,
  onCycleTheme
}: AppHeaderProps) {
  const { locale, setLocale, t } = useI18n();
  const [editingLabel, setEditingLabel] = useState(false);
  const [draftLabel, setDraftLabel] = useState(deviceLabel);
  const labelInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingLabel) {
      labelInputRef.current?.focus();
      labelInputRef.current?.select();
    }
  }, [editingLabel]);

  const startEditing = () => {
    setDraftLabel(deviceLabel);
    setEditingLabel(true);
  };

  const commitLabel = () => {
    const clean = draftLabel.trim().slice(0, 64);
    if (clean) {
      onSaveDeviceLabel(clean);
    }
    setEditingLabel(false);
  };

  const cancelEditing = () => {
    setDraftLabel(deviceLabel);
    setEditingLabel(false);
  };

  const displayLabel = deviceLabel.trim() || t.app.defaultDeviceLabel;

  return (
    <header>
      <div className="header-brand">
        <div className="header-logo-icon" aria-hidden="true">
          <svg viewBox="0 0 64 64" width="44" height="44" fill="currentColor">
            <polygon points="34.5,9 15.5,34.5 31.4,34.5 28.8,55 48.6,28.2 32.6,28.2" />
          </svg>
        </div>
        <div className="header-text">
          <h1>PeerDrop</h1>
          <p className="header-subtitle">{t.app.subtitle}</p>
        </div>
      </div>
      <div className="header-actions">
        {editingLabel ? (
          <form
            className="device-pill-form"
            onSubmit={event => {
              event.preventDefault();
              commitLabel();
            }}
          >
            <input
              ref={labelInputRef}
              type="text"
              className="device-pill-input"
              aria-label={t.app.renameDeviceInputAria}
              maxLength={64}
              value={draftLabel}
              onChange={event => setDraftLabel(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelEditing();
                }
              }}
            />
            <button
              type="submit"
              className="device-pill-action device-pill-save"
              aria-label={t.app.saveDeviceNameAria}
            >
              ✓
            </button>
            <button
              type="button"
              className="secondary device-pill-action"
              aria-label={t.common.cancel}
              onClick={cancelEditing}
            >
              ✕
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="device-pill"
            title={t.app.renameDeviceTitle}
            onClick={startEditing}
          >
            <span className="device-pill-icon">💻</span>
            <span className="device-pill-name">{displayLabel}</span>
            <span className="device-pill-edit">✏️</span>
          </button>
        )}
        <button
          type="button"
          className="lang-toggle-btn"
          data-testid="lang-toggle"
          aria-label={t.common.languageToggleAria}
          onClick={() => setLocale(locale === 'en' ? 'vi' : 'en')}
        >
          {t.common.languageCode}
        </button>
        {canInstall && onInstallApp && (
          <button
            type="button"
            className="install-app-btn"
            data-testid="install-app-btn"
            title={t.app.installAppTitle}
            aria-label={t.app.installAppAria}
            onClick={onInstallApp}
          >
            {t.app.installApp}
          </button>
        )}
        <button
          type="button"
          className="theme-toggle-btn"
          aria-label={t.app.themeToggleAria}
          onClick={onCycleTheme}
        >
          {t.app.themes[themePref]}
        </button>
      </div>
    </header>
  );
}
