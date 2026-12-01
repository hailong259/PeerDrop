import type { ReactNode, RefObject } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { normalizePairingCode } from './invitation-link';

interface JoinByCodeProps {
  label: string;
  manualCode: string;
  canJoin: boolean;
  scanning: boolean;
  joining: RefObject<boolean>;
  cameraRef: RefObject<HTMLVideoElement | null>;
  errorNode: ReactNode;
  onLabelChange: (value: string) => void;
  onManualCodeChange: (value: string) => void;
  onJoin: (code: string) => Promise<void>;
  onOpenCamera: () => Promise<void>;
  onCancelCamera: () => void;
}

export function JoinByCode({
  label,
  manualCode,
  canJoin,
  scanning,
  joining,
  cameraRef,
  errorNode,
  onLabelChange,
  onManualCodeChange,
  onJoin,
  onOpenCamera,
  onCancelCamera
}: JoinByCodeProps) {
  const { t } = useI18n();
  const codeToSubmit = normalizePairingCode(manualCode);

  return (
    <section className="card join-card" aria-label={t.pairing.joinTitle}>
      <div className="card-header-icon">🔗</div>
      <h2>{t.pairing.joinTitle}</h2>
      <label>
        {t.pairing.deviceLabel}
        <input
          aria-label={t.pairing.deviceLabel}
          value={label}
          maxLength={64}
          placeholder={t.pairing.deviceLabelPlaceholder}
          onChange={event => onLabelChange(event.target.value)}
        />
      </label>
      <form
        onSubmit={event => {
          event.preventDefault();
          if (!canJoin || !codeToSubmit || joining.current) return;
          onCancelCamera();
          void onJoin(codeToSubmit);
        }}
      >
        <label>
          {t.pairing.manualCodeLabel}
          <input
            className="manual-pair-code"
            value={manualCode}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder={t.pairing.manualCodePlaceholder}
            disabled={!canJoin}
            onChange={event => onManualCodeChange(event.target.value)}
          />
        </label>
        <div className="actions">
          <button type="submit" disabled={!canJoin || !codeToSubmit}>
            {t.pairing.joinSubmit}
          </button>
          {scanning ? (
            <button type="button" className="secondary" onClick={onCancelCamera}>
              {t.pairing.cancelScan}
            </button>
          ) : (
            <button
              type="button"
              className="secondary"
              disabled={!canJoin}
              onClick={() => void onOpenCamera()}
            >
              {t.pairing.scanQrButton}
            </button>
          )}
        </div>
      </form>
      {errorNode}
      <div className="camera-preview" hidden={!scanning}>
        <video ref={cameraRef} muted playsInline aria-label={t.pairing.cameraAria} />
      </div>
    </section>
  );
}
