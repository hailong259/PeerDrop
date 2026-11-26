import { useI18n } from '../i18n/I18nContext';

export function StandbyZone() {
  const { t } = useI18n();

  return (
    <div className="standby-zone card">
      <div className="standby-icon">📂</div>
      <h3>{t.app.standbyTitle}</h3>
      <p className="standby-text">{t.app.standbyDescription}</p>
      <div className="standby-tags">
        <span className="standby-tag">{t.app.standbyTags.direct}</span>
        <span className="standby-tag">{t.app.standbyTags.encrypted}</span>
        <span className="standby-tag">{t.app.standbyTags.unlimited}</span>
        <span className="standby-tag">{t.app.standbyTags.autoCleanup}</span>
      </div>
    </div>
  );
}
