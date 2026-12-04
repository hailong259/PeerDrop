import { useRef, type ReactNode, type RefObject } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { normalizePairingCode } from './invitation-link';
import { QrScannerModal } from './QrScannerModal';
import type { QrScanPhase } from './useQrScanner';

interface JoinByCodeProps {
  label: string;
  manualCode: string;
  canJoin: boolean;
  scanPhase: QrScanPhase;
  invalidQrWarning: boolean;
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
  scanPhase,
  invalidQrWarning,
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
  const manualInputRef = useRef<HTMLInputElement>(null);
  const scanButtonRef = useRef<HTMLButtonElement>(null);
  const codeToSubmit = normalizePairingCode(manualCode);
  const isRequesting = scanPhase === 'requesting';
  const modalOpen = scanPhase === 'starting' || scanPhase === 'scanning';

  function handleSwitchToManual() {
    onCancelCamera();
    queueMicrotask(() => {
      manualInputRef.current?.focus();
    });
  }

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
            ref={manualInputRef}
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
          {isRequesting ? (
            <button type="button" className="secondary" onClick={onCancelCamera}>
              {t.pairing.cancelScan}
            </button>
          ) : (
            <button
              ref={scanButtonRef}
              type="button"
              className="secondary"
              disabled={!canJoin || modalOpen}
              onClick={() => void onOpenCamera()}
            >
              {t.pairing.scanQrButton}
            </button>
          )}
        </div>
      </form>
      {isRequesting && (
        <output className="camera-pending-note">{t.pairing.cameraPermissionPending}</output>
      )}
      {errorNode}
      <QrScannerModal
        open={modalOpen}
        starting={scanPhase === 'starting'}
        invalidQrWarning={invalidQrWarning}
        cameraRef={cameraRef}
        returnFocusRef={scanButtonRef}
        onCancel={onCancelCamera}
        onSwitchToManual={handleSwitchToManual}
      />
    </section>
  );
}
