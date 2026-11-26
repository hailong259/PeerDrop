import type { ThemePreference } from '../features/theme/theme';
import { useI18n } from '../i18n/I18nContext';

interface AppHeaderProps {
  deviceLabel: string;
  onEditDeviceLabel: () => void;
  themePref: ThemePreference;
  onCycleTheme: () => void;
}

export function AppHeader({
  deviceLabel,
  onEditDeviceLabel,
  themePref,
  onCycleTheme
}: AppHeaderProps) {
  const { locale, setLocale, t } = useI18n();

  return (
    <header>
      <div className="header-brand">
        <div className="header-logo-icon">⚡</div>
        <div className="header-text">
          <h1>PeerDrop</h1>
          <p className="header-subtitle">{t.app.subtitle}</p>
        </div>
      </div>
      <div className="header-actions">
        <button
          type="button"
          className="device-pill"
          title={t.app.renameDeviceTitle}
          onClick={onEditDeviceLabel}
        >
          <span className="device-pill-icon">💻</span>
          <span className="device-pill-name">{deviceLabel}</span>
          <span className="device-pill-edit">✏️</span>
        </button>
        <button
          type="button"
          className="lang-toggle-btn"
          data-testid="lang-toggle"
          aria-label={t.common.languageToggleAria}
          onClick={() => setLocale(locale === 'en' ? 'vi' : 'en')}
        >
          {t.common.languageCode}
        </button>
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
