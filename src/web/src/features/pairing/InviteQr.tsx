import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { copyToClipboard } from '../../shared/clipboard';
import type { Invitation } from './session-types';

interface InviteQrProps {
  invitation: Invitation | null;
  isOwner: boolean;
  ready: boolean;
  busy: boolean;
  scanning: boolean;
  directJoin: boolean;
  onDirectJoinChange: (value: boolean) => void;
  onCreate: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onQrError: () => void;
}

export function InviteQr({
  invitation,
  isOwner,
  ready,
  busy,
  scanning,
  directJoin,
  onDirectJoinChange,
  onCreate,
  onRefresh,
  onQrError
}: InviteQrProps) {
  const { locale, t, format } = useI18n();
  const quickPairId = useId();
  const [qrState, setQrState] = useState<{ url: string; dataUrl: string } | null>(null);
  const [copiedInvite, setCopiedInvite] = useState<'code' | 'link' | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enlargedQr = useRef<HTMLDialogElement>(null);

  const invitationUrl = invitation?.url ?? '';
  const qr = qrState && qrState.url === invitationUrl ? qrState.dataUrl : '';
  const timeLocale = locale === 'vi' ? 'vi-VN' : 'en-US';

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (invitationUrl) {
      void import('qrcode')
        .then(({ default: QRCode }) =>
          QRCode.toDataURL(invitationUrl, {
            width: 220,
            margin: 2,
            errorCorrectionLevel: 'M'
          })
        )
        .then(value => {
          if (active) setQrState({ url: invitationUrl, dataUrl: value });
        })
        .catch(() => {
          if (active) onQrError();
        });
    }
    return () => {
      active = false;
    };
  }, [invitationUrl, onQrError]);

  async function handleCopyInvite(kind: 'code' | 'link', value: string) {
    const ok = await copyToClipboard(value);
    if (!ok) return;
    setCopiedInvite(kind);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedInvite(null);
    }, 2000);
  }

  return (
    <>
      <section className="card invite-card" aria-label={t.pairing.inviteTitle}>
        <div className="card-header-icon">📡</div>
        <h2>{t.pairing.inviteTitle}</h2>
        {invitation && isOwner ? (
          <>
            <div className="invitation">
              {qr && (
                <button
                  type="button"
                  className="qr-button"
                  aria-label={t.pairing.qrZoomAria}
                  onClick={() => enlargedQr.current?.showModal()}
                >
                  <img
                    data-testid="pair-qr"
                    src={qr}
                    width={148}
                    height={148}
                    alt={t.pairing.qrImgAlt}
                  />
                  <span className="qr-zoom-hint">{t.pairing.qrZoomHint}</span>
                </button>
              )}
              <div className="invitation-details">
                <div className="pair-code-row">
                  <strong data-testid="pair-code" className="pair-code">
                    {invitation.code}
                  </strong>
                  <button
                    type="button"
                    className="secondary copy-invite-btn"
                    data-testid="copy-pair-code"
                    onClick={() => void handleCopyInvite('code', invitation.code)}
                  >
                    {copiedInvite === 'code' ? t.textShare.copied : t.pairing.copyCode}
                  </button>
                </div>
                <div className="invitation-link-row">
                  <a data-testid="invitation-link" href={invitationUrl}>
                    {t.pairing.invitationLink}
                  </a>
                  <button
                    type="button"
                    className="secondary copy-invite-btn"
                    data-testid="copy-invite-link"
                    onClick={() => void handleCopyInvite('link', invitationUrl)}
                  >
                    {copiedInvite === 'link' ? t.textShare.copied : t.pairing.copyLink}
                  </button>
                </div>
                <p className="expiry-text">
                  {format(t.pairing.expiresAt, {
                    time: new Date(invitation.expiresAt).toLocaleTimeString(timeLocale)
                  })}
                </p>
              </div>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={!ready || busy}
              onClick={() => {
                setCopiedInvite(null);
                void onRefresh();
              }}
            >
              {t.pairing.refreshCode}
            </button>
          </>
        ) : (
          <>
            <p className="card-subtitle">{t.pairing.inviteSubtitle}</p>
            <label
              htmlFor={quickPairId}
              className="quick-pair-toggle"
              data-enabled={directJoin ? 'true' : 'false'}
            >
              <span className="quick-pair-info">
                <span className="quick-pair-icon" aria-hidden="true">
                  ⚡
                </span>
                <span className="quick-pair-copy">
                  <span className="quick-pair-heading">
                    <span className="quick-pair-title">{t.pairing.quickPairTitle}</span>
                    <span className="quick-pair-badge">
                      {directJoin ? t.pairing.quickPairBadgeOn : t.pairing.quickPairBadgeOff}
                    </span>
                  </span>
                  <span className="quick-pair-desc">
                    {directJoin ? t.pairing.quickPairDescOn : t.pairing.quickPairDescOff}
                  </span>
                </span>
              </span>
              <input
                id={quickPairId}
                type="checkbox"
                aria-label={t.pairing.quickPairTitle}
                className="quick-pair-checkbox"
                checked={directJoin}
                onChange={e => onDirectJoinChange(e.target.checked)}
              />
            </label>
            <button
              type="button"
              className="create-session-btn"
              disabled={!ready || busy || scanning}
              onClick={() => void onCreate()}
            >
              {t.pairing.createSession}
            </button>
          </>
        )}
      </section>

      {qr && (
        // Keyboard dismissal uses Escape (native dialog) and the Close button; onClick closes on backdrop click.
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
        <dialog
          ref={enlargedQr}
          className="qr-dialog"
          aria-label={t.pairing.qrDialogAria}
          onClick={e => {
            if (e.target === enlargedQr.current) enlargedQr.current?.close();
          }}
        >
          <div className="qr-dialog-content">
            <div className="qr-image-wrapper">
              <img width={320} height={320} src={qr} alt={t.pairing.qrDialogImgAlt} />
            </div>
            <p className="qr-dialog-code">
              {t.pairing.qrDialogCodeLabel} <strong>{invitation?.code}</strong>
            </p>
            <p className="qr-dialog-hint">{t.pairing.qrDialogHint}</p>
          </div>
          <form method="dialog">
            <button type="submit">{t.common.close}</button>
          </form>
        </dialog>
      )}
    </>
  );
}
