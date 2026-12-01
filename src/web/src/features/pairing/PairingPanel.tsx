import { useCallback, useEffect, useId, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { getDictionary } from '../../i18n';
import { useI18n } from '../../i18n/I18nContext';
import { copyToClipboard } from '../../shared/clipboard';
import { normalizePairingCode, parseInvitationUrl } from './invitation-link';
import { ApiError, SessionClient } from './session-client';
import type { Invitation, JoinRequestView, SessionView } from './session-types';
import { SignalingClient } from './signalr-client';

interface Props {
  api: SessionClient;
  signaling: SignalingClient;
  deviceLabel?: string;
  onDeviceLabelChange?: (label: string) => void;
  onSessionChange?: (session: SessionView | null, actorId: string, isReconnect?: boolean) => void;
  onUserClose?: () => void;
  onControlReset?: () => void;
  canResetControl?: boolean;
  onRequestCloseRef?: { current: (() => Promise<void>) | null };
}

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : 'REQUEST_FAILED');

export const labelKey = 'peerdrop-device-label';
export const sessionStoreKey = 'peerdrop-active-session';

export function savedLabel(): string {
  const fallback = getDictionary().app.defaultDeviceLabel;
  try {
    return localStorage.getItem(labelKey) ?? fallback;
  } catch {
    return fallback;
  }
}

function readInitialStartupInvite(): { code: string | null } | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('code')) return null;
    return { code: parseInvitationUrl(url.href, window.location.origin) };
  } catch {
    return null;
  }
}

export function PairingPanel({
  api,
  signaling,
  deviceLabel,
  onDeviceLabelChange,
  onSessionChange,
  onUserClose,
  onControlReset,
  canResetControl = true,
  onRequestCloseRef
}: Props) {
  const { locale, t, format } = useI18n();
  const quickPairId = useId();
  const [actorId, setActorId] = useState('');
  const actorRef = useRef('');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [phase, setPhase] = useState<'idle' | 'inviting' | 'pending' | 'paired' | 'closed'>('idle');
  const [session, setSession] = useState<SessionView | null>(null);
  const sessionRef = useRef<SessionView | null>(null);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [qrState, setQrState] = useState<{ url: string; dataUrl: string } | null>(null);
  const [copiedInvite, setCopiedInvite] = useState<'code' | 'link' | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pending, setPending] = useState<JoinRequestView | null>(null);
  const pendingRef = useRef<JoinRequestView | null>(null);
  const [requests, setRequests] = useState<JoinRequestView[]>([]);
  const resolutions = useRef(new Map<string, string>());
  const [internalLabel, setInternalLabel] = useState(savedLabel);
  const label = deviceLabel ?? internalLabel;
  const updateLabel = (value: string) => {
    if (onDeviceLabelChange) {
      onDeviceLabelChange(value);
      return;
    }
    setInternalLabel(value);
    try {
      localStorage.setItem(labelKey, value);
    } catch {
      // ignore storage errors
    }
  };
  const [directJoin, setDirectJoin] = useState(true);
  const [manualCode, setManualCode] = useState('');
  const [startupInvite] = useState<{
    code: string | null;
  } | null>(readInitialStartupInvite);
  const [retryInvite, setRetryInvite] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const scanner = useRef<AbortController | null>(null);
  const camera = useRef<HTMLVideoElement>(null);
  const enlargedQr = useRef<HTMLDialogElement>(null);
  const joining = useRef(false);
  const usedStartupInvite = useRef(false);
  const [error, setError] = useState(() =>
    startupInvite && !startupInvite.code ? 'INVITATION_INVALID' : ''
  );
  const [control, setControl] = useState('connecting');
  const onSessionChangeRef = useRef(onSessionChange);
  const onUserCloseRef = useRef(onUserClose);
  const joinRef = useRef<(code: string) => Promise<void>>(async () => {});
  const [prevConnDeps, setPrevConnDeps] = useState({ api, signaling, retry });

  if (
    prevConnDeps.api !== api ||
    prevConnDeps.signaling !== signaling ||
    prevConnDeps.retry !== retry
  ) {
    setPrevConnDeps({ api, signaling, retry });
    setReady(false);
  }

  useEffect(() => {
    onSessionChangeRef.current = onSessionChange;
  }, [onSessionChange]);

  useEffect(() => {
    onUserCloseRef.current = onUserClose;
  }, [onUserClose]);

  const isOwner = session?.ownerId === actorId;
  const invitationUrl = invitation?.url ?? '';
  const qr = qrState && qrState.url === invitationUrl ? qrState.dataUrl : '';
  const codeToSubmit = normalizePairingCode(manualCode);
  const canJoin = ready && !busy && !session && !pending;
  const showPairOptions = !pending && phase !== 'paired';
  const showErrorInJoin =
    showPairOptions &&
    [
      'INVITATION_INVALID',
      'INVITATION_REFRESHED',
      'SELF_JOIN',
      'QR_INVITATION_INVALID',
      'CAMERA_UNAVAILABLE'
    ].includes(error);

  const updateSession = useCallback((value: SessionView | null, isReconnect = false) => {
    sessionRef.current = value;
    setSession(value);
    if (value && value.state === 'paired') {
      try {
        sessionStorage.setItem(sessionStoreKey, value.sessionId);
      } catch {
        // ignore storage errors
      }
    } else {
      try {
        sessionStorage.removeItem(sessionStoreKey);
      } catch {
        // ignore storage errors
      }
    }
    onSessionChangeRef.current?.(value, actorRef.current, isReconnect);
  }, []);

  const updatePending = useCallback((value: JoinRequestView | null) => {
    pendingRef.current = value;
    setPending(value);
  }, []);

  function isPaired() {
    return sessionRef.current?.state === 'paired';
  }

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has('code')) {
      url.searchParams.delete('code');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  }, []);

  useEffect(() => {
    return () => {
      scanner.current?.abort();
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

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

  useEffect(() => {
    let active = true;
    const unsubscribers = [
      signaling.on('ConnectionState', value => {
        if (active) {
          setControl(value.state);
          setReady(value.state === 'connected');
          if (value.state === 'connected') {
            setError(prev =>
              prev === 'NETWORK_ERROR' || prev === 'SIGNALING_UNAVAILABLE' ? '' : prev
            );
          }
        }
      }),
      signaling.on('JoinRequested', request => {
        if (
          sessionRef.current?.sessionId === request.sessionId &&
          sessionRef.current.state === 'inviting'
        ) {
          setRequests(current =>
            [...current.filter(item => item.requestId !== request.requestId), request].slice(-3)
          );
        }
      }),
      signaling.on('SessionChanged', value => {
        if (value.ownerId !== actorRef.current && value.guestId !== actorRef.current) {
          return;
        }
        const isReconnect =
          sessionRef.current?.sessionId === value.sessionId &&
          sessionRef.current?.state === 'paired' &&
          value.state === 'paired';
        updateSession(value, isReconnect);
        setPhase(value.state === 'paired' ? 'paired' : 'inviting');
        if (value.state === 'paired') {
          updatePending(null);
          setRequests([]);
          setInvitation(null);
        }
        if (signaling.observedSessionId !== value.sessionId) {
          void signaling.observe(value.sessionId).catch(failure => setError(codeOf(failure)));
        }
      }),
      signaling.on('JoinRequestResolved', value => {
        resolutions.current.set(value.requestId, value.reason);
        while (resolutions.current.size > 32) {
          resolutions.current.delete(resolutions.current.keys().next().value!);
        }
        if (pendingRef.current?.requestId === value.requestId) {
          updatePending(null);
          setPhase('idle');
          setError(value.reason);
        }
      }),
      signaling.on('ControlSessionExpired', value => {
        if (sessionRef.current?.sessionId === value.sessionId) {
          try {
            sessionStorage.removeItem(sessionStoreKey);
          } catch {
            // ignore storage errors
          }
          setReady(false);
          setControl('unavailable');
          setError(value.reason);
        }
      }),
      signaling.on('CredentialInvalidated', value => {
        setReady(false);
        setControl('unavailable');
        setError(value.reason);
      }),
      signaling.on('UserClosedSession', value => {
        if (sessionRef.current?.sessionId === value.sessionId) {
          try {
            sessionStorage.removeItem(sessionStoreKey);
          } catch {
            // ignore storage errors
          }
          onUserCloseRef.current?.();
          updateSession(null);
          updatePending(null);
          setRequests([]);
          setInvitation(null);
          setPhase('closed');
        }
      })
    ];

    void (async () => {
      try {
        const actor = await api.bootstrap();
        if (!active) return;
        actorRef.current = actor.actorId;
        setActorId(actor.actorId);
        await signaling.start();
        if (active) {
          setReady(true);
          setError('');
        }
        const savedSessionId = (() => {
          try {
            return sessionStorage.getItem(sessionStoreKey);
          } catch {
            return null;
          }
        })();
        if (savedSessionId && active) {
          const activeSession = await api.getCurrentSession(savedSessionId).catch(() => null);
          if (activeSession && activeSession.state === 'paired' && active) {
            updateSession(activeSession, true);
            setPhase('paired');
            updatePending(null);
            setRequests([]);
            setInvitation(null);
            await signaling.observe(activeSession.sessionId).catch(() => {});
          } else {
            try {
              sessionStorage.removeItem(sessionStoreKey);
            } catch {
              // ignore storage errors
            }
          }
        }
      } catch (failure) {
        if (active) {
          setError(codeOf(failure));
          setReady(false);
        }
      }
    })();

    return () => {
      active = false;
      unsubscribers.forEach(unsubscribe => unsubscribe());
      void signaling.stop();
    };
  }, [api, signaling, retry, updatePending, updateSession]);

  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(
      () => {
        if (pendingRef.current?.requestId === pending.requestId) {
          updatePending(null);
          setPhase('idle');
          setError('REQUEST_EXPIRED');
        }
      },
      Math.max(0, Date.parse(pending.expiresAt) - Date.now())
    );
    return () => clearTimeout(timer);
  }, [pending, updatePending]);

  useEffect(() => {
    if (!session || !ready) return;
    const timer = setInterval(() => {
      void signaling.heartbeat(session.sessionId).catch(failure => {
        setError(codeOf(failure));
        setReady(false);
      });
    }, 20000);
    return () => clearInterval(timer);
  }, [session, ready, signaling]);

  useEffect(() => {
    let active = true;
    if (invitationUrl) {
      void QRCode.toDataURL(invitationUrl, {
        width: 220,
        margin: 2,
        errorCorrectionLevel: 'M'
      })
        .then(value => {
          if (active) setQrState({ url: invitationUrl, dataUrl: value });
        })
        .catch(() => {
          if (active) setError('QR_FAILED');
        });
    }
    return () => {
      active = false;
    };
  }, [invitationUrl]);

  useEffect(() => {
    if (!ready || !actorId || !startupInvite || usedStartupInvite.current) {
      return;
    }
    usedStartupInvite.current = true;
    if (startupInvite.code) void joinRef.current(startupInvite.code);
  }, [ready, actorId, startupInvite]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(codeOf(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  async function create() {
    await run(async () => {
      const created = await api.create(label.trim() || t.app.defaultDeviceLabel, directJoin);
      updateSession(created.session);
      setInvitation(created.invitation);
      setPhase('inviting');
      await signaling.observe(created.session.sessionId);
    });
  }

  async function join(code: string) {
    if (joining.current || sessionRef.current || pendingRef.current) return;
    joining.current = true;
    setBusy(true);
    setError('');
    setRetryInvite(null);
    try {
      const result = await api.join(code, label.trim() || t.app.defaultDeviceLabel);
      if ('session' in result && result.session) {
        updateSession(result.session);
        setPhase('paired');
        await signaling.observe(result.session.sessionId);
        return;
      }
      const request = result as JoinRequestView;
      const resolved = resolutions.current.get(request.requestId);
      if (resolved) {
        setError(resolved);
        return;
      }
      if (isPaired()) return;
      updatePending(request);
      setPhase('pending');
    } catch (failure) {
      const reason = codeOf(failure);
      setError(reason);
      if (reason === 'NETWORK_ERROR' || reason === 'SIGNALING_UNAVAILABLE') {
        setRetryInvite(code);
      }
    } finally {
      joining.current = false;
      setBusy(false);
    }
  }

  async function openCamera() {
    const video = camera.current;
    if (!video || scanner.current || joining.current) return;
    const controlAbort = new AbortController();
    scanner.current = controlAbort;
    setScanning(true);
    setError('');
    try {
      const { scanInvitation } = await import('./qr-scanner');
      const code = await scanInvitation(video, window.location.origin, controlAbort.signal);
      if (!controlAbort.signal.aborted) await join(code);
    } catch (failure) {
      if (!controlAbort.signal.aborted) {
        setError(
          failure instanceof Error && failure.message === 'QR_INVITATION_INVALID'
            ? 'QR_INVITATION_INVALID'
            : 'CAMERA_UNAVAILABLE'
        );
      }
    } finally {
      if (scanner.current === controlAbort) {
        scanner.current = null;
        setScanning(false);
      }
    }
  }

  function cancelCamera() {
    scanner.current?.abort();
    scanner.current = null;
    setScanning(false);
  }

  async function approve(request: JoinRequestView) {
    await run(async () => {
      const paired = await api.approve(request.sessionId, request.requestId);
      updateSession(paired);
      setPhase('paired');
      setInvitation(null);
      setRequests([]);
    });
  }

  async function reject(request: JoinRequestView) {
    await run(async () => {
      await api.reject(request.sessionId, request.requestId);
      setRequests(items => items.filter(item => item.requestId !== request.requestId));
    });
  }

  async function refresh() {
    if (session) {
      await run(async () => {
        setCopiedInvite(null);
        setInvitation(await api.refreshInvitation(session.sessionId));
        setRequests([]);
      });
    }
  }

  const close = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    try {
      sessionStorage.removeItem(sessionStoreKey);
    } catch {
      // ignore storage errors
    }
    onUserCloseRef.current?.();
    updateSession(null);
    updatePending(null);
    setInvitation(null);
    setRequests([]);
    setPhase('closed');
    if (current.ownerId === actorRef.current) {
      await run(() => api.close(current.sessionId));
    }
  }, [api, run, updatePending, updateSession]);

  useEffect(() => {
    joinRef.current = join;
  });

  useEffect(() => {
    if (onRequestCloseRef) {
      onRequestCloseRef.current = close;
      return () => {
        onRequestCloseRef.current = null;
      };
    }
  }, [onRequestCloseRef, close]);

  async function resetControl() {
    await run(async () => {
      try {
        sessionStorage.removeItem(sessionStoreKey);
      } catch {
        // ignore storage errors
      }
      await signaling.resetControl();
      sessionRef.current = null;
      setSession(null);
      updatePending(null);
      setRequests([]);
      setInvitation(null);
      setPhase('idle');
      onControlReset?.();
      const actor = await api.bootstrap();
      actorRef.current = actor.actorId;
      setActorId(actor.actorId);
      await signaling.start();
      setReady(true);
      setControl('connected');
    });
  }

  const errorMessage = error ? (
    <p role="alert" className="error" data-error-code={error}>
      {t.pairing.errors[error] ?? t.pairing.requestFallbackError}
    </p>
  ) : null;

  const timeLocale = locale === 'vi' ? 'vi-VN' : 'en-US';

  return (
    <section className="pairing" aria-label={t.pairing.regionAria}>
      <div className={`status-line${phase === 'paired' ? ' status-line-hidden' : ''}`}>
        <div className="status-badge-wrapper">
          <span className="pair-status-dot" data-state={phase} />
          <span data-testid="pair-status" data-state={phase}>
            {t.pairing.phases[phase]}
          </span>
        </div>
        <small data-testid="control-status" data-state={control} className="control-status-badge">
          <span className={`control-indicator-dot dot-${control}`} />
          {control === 'connected' ? t.pairing.controlConnected : t.pairing.controlDisconnected}
        </small>
      </div>

      {typeof RTCPeerConnection !== 'function' && (
        <p className="notice" data-testid="capability-warning">
          {t.pairing.webrtcUnsupported}
        </p>
      )}

      {!showErrorInJoin && errorMessage}

      {retryInvite && (
        <button type="button" disabled={!ready || busy} onClick={() => void join(retryInvite)}>
          {t.pairing.retryInvite}
        </button>
      )}

      {!ready && (
        <button type="button" className="retry-btn" onClick={() => setRetry(value => value + 1)}>
          {t.pairing.retryConnection}
        </button>
      )}

      {!ready && session && (
        <div className="actions">
          <button
            type="button"
            disabled={!canResetControl || busy}
            onClick={() => void resetControl()}
          >
            {t.pairing.resetControl}
          </button>
          {!canResetControl && <p className="storage-note">{t.pairing.resetControlBusyNote}</p>}
        </div>
      )}

      {showPairOptions && (
        <div className="pair-options">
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
                  onClick={() => void refresh()}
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
                    onChange={e => setDirectJoin(e.target.checked)}
                  />
                </label>
                <button
                  type="button"
                  className="create-session-btn"
                  disabled={!ready || busy || scanning}
                  onClick={() => void create()}
                >
                  {t.pairing.createSession}
                </button>
              </>
            )}
          </section>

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
                onChange={event => {
                  updateLabel(event.target.value);
                }}
              />
            </label>
            <form
              onSubmit={event => {
                event.preventDefault();
                if (!canJoin || !codeToSubmit || joining.current) return;
                cancelCamera();
                void join(codeToSubmit);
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
                  onChange={event => setManualCode(event.target.value)}
                />
              </label>
              <div className="actions">
                <button type="submit" disabled={!canJoin || !codeToSubmit}>
                  {t.pairing.joinSubmit}
                </button>
                {scanning ? (
                  <button type="button" className="secondary" onClick={cancelCamera}>
                    {t.pairing.cancelScan}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="secondary"
                    disabled={!canJoin}
                    onClick={() => void openCamera()}
                  >
                    {t.pairing.scanQrButton}
                  </button>
                )}
              </div>
            </form>
            {showErrorInJoin && errorMessage}
            <div className="camera-preview" hidden={!scanning}>
              <video ref={camera} muted playsInline aria-label={t.pairing.cameraAria} />
            </div>
          </section>
        </div>
      )}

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

      {pending && (
        <div className="card pending-card">
          <h2>{t.pairing.pendingTitle}</h2>
          <p>
            {t.pairing.pendingDescPrefix}
            <strong data-testid="request-reference">{pending.reference}</strong>
            {t.pairing.pendingDescSuffix}
          </p>
        </div>
      )}

      {isOwner &&
        requests.map(request => (
          <article
            className="card approval-card"
            key={request.requestId}
            data-testid="pending-peer"
          >
            <h3>{request.label || t.pairing.guestFallbackName}</h3>
            <p>
              {t.pairing.requestCodeLabel} <strong>{request.reference}</strong>
            </p>
            <div className="actions">
              <button
                type="button"
                data-testid="approve-peer"
                disabled={!ready || busy}
                onClick={() => void approve(request)}
              >
                {t.pairing.approve}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!ready || busy}
                onClick={() => void reject(request)}
              >
                {t.common.reject}
              </button>
            </div>
          </article>
        ))}
    </section>
  );
}
