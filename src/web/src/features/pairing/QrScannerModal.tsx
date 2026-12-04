import { useEffect, useId, useRef, type RefObject } from 'react';
import { useI18n } from '../../i18n/I18nContext';

export interface QrScannerModalProps {
  open: boolean;
  starting: boolean;
  invalidQrWarning: boolean;
  cameraRef: RefObject<HTMLVideoElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onCancel: () => void;
  onSwitchToManual: () => void;
}

export function QrScannerModal({
  open,
  starting,
  invalidQrWarning,
  cameraRef,
  returnFocusRef,
  onCancel,
  onSwitchToManual
}: QrScannerModalProps) {
  const { t } = useI18n();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const skipFocusRestoreRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !wasOpenRef.current) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
      wasOpenRef.current = true;
    } else if (!open && wasOpenRef.current) {
      if (dialog.open) {
        if (typeof dialog.close === 'function') {
          dialog.close();
        } else {
          dialog.removeAttribute('open');
        }
      }
      wasOpenRef.current = false;
      if (skipFocusRestoreRef.current) {
        skipFocusRestoreRef.current = false;
      } else if (returnFocusRef?.current && returnFocusRef.current.isConnected) {
        returnFocusRef.current.focus();
      } else {
        previousFocusRef.current?.focus?.();
      }
      previousFocusRef.current = null;
    }
  }, [open, returnFocusRef]);

  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      if (dialog?.open) {
        if (typeof dialog.close === 'function') {
          dialog.close();
        } else {
          dialog.removeAttribute('open');
        }
      }
    };
  }, []);

  function handleSwitchToManual() {
    skipFocusRestoreRef.current = true;
    onSwitchToManual();
  }

  return (
    // Keyboard dismissal uses Escape (onCancel) and the Cancel button; onClick closes on backdrop click.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="qr-scanner-dialog"
      data-testid="qr-scanner-dialog"
      onCancel={event => {
        event.preventDefault();
        onCancel();
      }}
      onClick={event => {
        if (event.target === dialogRef.current) onCancel();
      }}
    >
      <div className="qr-scanner-panel">
        <div className="qr-scanner-handle" aria-hidden="true" />
        {open && (
          <div className="qr-scanner-header">
            <div className="qr-scanner-titles">
              <h2 id={titleId}>{t.pairing.scannerTitle}</h2>
              <p>{t.pairing.scannerSubtitle}</p>
            </div>
            <button type="button" className="secondary qr-scanner-close" onClick={onCancel}>
              {t.pairing.cancelScan}
            </button>
          </div>
        )}

        <div className="qr-scanner-stage" data-starting={starting ? 'true' : 'false'}>
          <video
            ref={cameraRef}
            className="qr-scanner-video"
            muted
            playsInline
            aria-label={t.pairing.cameraAria}
          />
          {open && starting && (
            <output className="qr-scanner-loading">
              <span className="qr-scanner-spinner" aria-hidden="true" />
              <span>{t.pairing.cameraStarting}</span>
            </output>
          )}
          {open && (
            <div className="qr-scanner-overlay" aria-hidden="true">
              <div className={`qr-scanner-reticle${invalidQrWarning ? ' is-warning' : ''}`}>
                <span className="qr-corner qr-corner-tl" />
                <span className="qr-corner qr-corner-tr" />
                <span className="qr-corner qr-corner-bl" />
                <span className="qr-corner qr-corner-br" />
                {!starting && <span className="qr-scanner-beam" />}
              </div>
            </div>
          )}
          {open && (
            <div className="qr-scanner-guide" aria-live="polite">
              <span>{starting ? t.pairing.cameraStarting : t.pairing.scannerGuide}</span>
            </div>
          )}
        </div>

        {open && invalidQrWarning && (
          <output className="qr-scanner-warning" data-testid="qr-invalid-warning">
            {t.pairing.qrInvalidContinue}
          </output>
        )}

        {open && (
          <div className="qr-scanner-footer">
            <button type="button" className="text-link-btn" onClick={handleSwitchToManual}>
              {t.pairing.switchToManual}
            </button>
            <span className="qr-scanner-esc">{t.pairing.escToCloseHint}</span>
          </div>
        )}
      </div>
    </dialog>
  );
}
