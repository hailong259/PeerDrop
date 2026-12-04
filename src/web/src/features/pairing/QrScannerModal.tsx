import { useEffect, useId, useRef, useState, type PointerEvent, type RefObject } from 'react';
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

const MOBILE_MEDIA_QUERY = '(max-width: 640px)';
const EXPAND_SWIPE_PX = -36;
const COLLAPSE_SWIPE_PX = 48;
const DISMISS_FROM_COMPACT_PX = 64;
const DISMISS_FROM_EXPANDED_PX = 140;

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
  const suppressHandleClickRef = useRef(false);
  const suppressBackdropClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [prevOpen, setPrevOpen] = useState(open);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open && expanded) {
      setExpanded(false);
    }
  }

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
      dragCleanupRef.current?.();
      dialog.removeAttribute('data-dragging');
      dialog.style.removeProperty('--qr-drag-y');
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
      dragCleanupRef.current?.();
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

  function handleDragStart(event: PointerEvent<HTMLDivElement>) {
    if (!open || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const isMobileViewport =
      typeof window.matchMedia === 'function'
        ? window.matchMedia(MOBILE_MEDIA_QUERY).matches
        : false;
    if (!isMobileViewport) return;

    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('button') && !target.closest('.qr-scanner-handle-btn')) return;

    const dialog = dialogRef.current;
    if (!dialog) return;

    dragCleanupRef.current?.();

    const startY = event.clientY;
    const startExpanded = expanded;
    let lastDy = 0;
    let moved = false;

    const finishDrag = (cancelled: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancelDrag);
      dragCleanupRef.current = null;
      dialog.removeAttribute('data-dragging');
      dialog.style.removeProperty('--qr-drag-y');

      if (cancelled || !moved) return;
      suppressHandleClickRef.current = true;
      suppressBackdropClickRef.current = true;
      setTimeout(() => {
        suppressHandleClickRef.current = false;
        suppressBackdropClickRef.current = false;
      }, 0);

      if (!startExpanded && lastDy <= EXPAND_SWIPE_PX) {
        setExpanded(true);
      } else if (startExpanded && lastDy >= DISMISS_FROM_EXPANDED_PX) {
        onCancel();
      } else if (startExpanded && lastDy >= COLLAPSE_SWIPE_PX) {
        setExpanded(false);
      } else if (!startExpanded && lastDy >= DISMISS_FROM_COMPACT_PX) {
        onCancel();
      }
    };

    const onMove = (moveEvent: globalThis.PointerEvent) => {
      lastDy = moveEvent.clientY - startY;
      if (Math.abs(lastDy) > 6) {
        moved = true;
        dialog.setAttribute('data-dragging', 'true');
      }
      if (!moved) return;
      const offset = startExpanded
        ? Math.max(0, Math.min(240, lastDy))
        : lastDy < 0
          ? Math.max(-48, lastDy * 0.35)
          : Math.min(240, lastDy);
      dialog.style.setProperty('--qr-drag-y', `${Math.round(offset)}px`);
    };

    const onUp = () => finishDrag(false);
    const onCancelDrag = () => finishDrag(true);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancelDrag);
    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancelDrag);
      dragCleanupRef.current = null;
    };
  }

  return (
    // Keyboard dismissal uses Escape (onCancel) and the Cancel button; onClick closes on backdrop click.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="qr-scanner-dialog"
      data-testid="qr-scanner-dialog"
      data-expanded={expanded ? 'true' : 'false'}
      onCancel={event => {
        event.preventDefault();
        onCancel();
      }}
      onClick={event => {
        if (suppressBackdropClickRef.current) {
          suppressBackdropClickRef.current = false;
          return;
        }
        if (event.target === dialogRef.current) onCancel();
      }}
    >
      <div className="qr-scanner-panel">
        <div className="qr-scanner-drag-zone" onPointerDown={handleDragStart}>
          {open && (
            <button
              type="button"
              className="qr-scanner-handle-btn"
              aria-label={expanded ? t.pairing.collapseScannerAria : t.pairing.expandScannerAria}
              aria-expanded={expanded}
              onClick={() => {
                if (suppressHandleClickRef.current) return;
                setExpanded(current => !current);
              }}
            >
              <span className="qr-scanner-handle" aria-hidden="true" />
            </button>
          )}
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
        </div>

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
          {open && !starting && (
            <div className="qr-scanner-guide" aria-live="polite">
              <span>{t.pairing.scannerGuide}</span>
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
