import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  createInitialPairingState,
  errorCodeOf,
  type PairingPhase,
  pairingReducer
} from './pairing-reducer';
import {
  clearSavedSessionId,
  readInitialStartupInvite,
  readSavedSessionId,
  writeSavedSessionId
} from './pairing-storage';
import { SessionClient } from './session-client';
import type { JoinRequestView, SessionView } from './session-types';
import { SignalingClient } from './signalr-client';
import { useQrScanner } from './useQrScanner';

export type { PairingPhase };

export interface UsePairingStateOptions {
  api: SessionClient;
  signaling: SignalingClient;
  defaultDeviceLabel: string;
  label: string;
  onSessionChange?: (session: SessionView | null, actorId: string, isReconnect?: boolean) => void;
  onUserClose?: () => void;
  onControlReset?: () => void;
  onRequestCloseRef?: { current: (() => Promise<void>) | null };
}

export function usePairingState({
  api,
  signaling,
  defaultDeviceLabel,
  label,
  onSessionChange,
  onUserClose,
  onControlReset,
  onRequestCloseRef
}: UsePairingStateOptions) {
  const [startupInvite] = useState(readInitialStartupInvite);
  const [state, dispatch] = useReducer(pairingReducer, startupInvite, createInitialPairingState);

  const actorRef = useRef('');
  const sessionRef = useRef<SessionView | null>(null);
  const pendingRef = useRef<JoinRequestView | null>(null);
  const resolutions = useRef(new Map<string, string>());
  const joining = useRef(false);
  const usedStartupInvite = useRef(false);
  const onSessionChangeRef = useRef(onSessionChange);
  const onUserCloseRef = useRef(onUserClose);
  const joinRef = useRef<(code: string) => Promise<void>>(async () => {});
  const renewTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(true);
  const [prevConnDeps, setPrevConnDeps] = useState({ api, signaling, retry: state.retry });

  if (
    prevConnDeps.api !== api ||
    prevConnDeps.signaling !== signaling ||
    prevConnDeps.retry !== state.retry
  ) {
    setPrevConnDeps({ api, signaling, retry: state.retry });
    dispatch({ type: 'SET_READY', ready: false });
  }

  useEffect(() => {
    onSessionChangeRef.current = onSessionChange;
  }, [onSessionChange]);

  useEffect(() => {
    onUserCloseRef.current = onUserClose;
  }, [onUserClose]);

  const syncSession = useCallback((value: SessionView | null, isReconnect = false) => {
    sessionRef.current = value;
    if (value && value.state === 'paired') {
      writeSavedSessionId(value.sessionId);
    } else {
      clearSavedSessionId();
    }
    onSessionChangeRef.current?.(value, actorRef.current, isReconnect);
  }, []);

  const syncPending = useCallback((value: JoinRequestView | null) => {
    pendingRef.current = value;
  }, []);

  const isPaired = () => sessionRef.current?.state === 'paired';

  const setError = useCallback((error: string) => dispatch({ type: 'SET_ERROR', error }), []);

  const {
    camera,
    scanning,
    scanPhase,
    invalidQrWarning,
    cameraErrorReason,
    openCamera,
    cancelCamera
  } = useQrScanner({
    canStart: () => !joining.current,
    onCode: code => joinRef.current(code),
    onError: setError
  });

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has('code')) {
      url.searchParams.delete('code');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  }, []);

  const clearRenewTimer = useCallback(() => {
    if (renewTimerRef.current !== undefined) {
      clearTimeout(renewTimerRef.current);
      renewTimerRef.current = undefined;
    }
  }, []);

  const scheduleRenew = useCallback(
    (expiresAt: string) => {
      const scheduleAfter = (delay: number) => {
        clearRenewTimer();
        if (!mountedRef.current || typeof api.renew !== 'function') return;
        renewTimerRef.current = setTimeout(() => {
          renewTimerRef.current = undefined;
          if (!mountedRef.current) return;
          void api
            .renew()
            .then(next => {
              if (mountedRef.current) arm(next.expiresAt);
            })
            .catch(failure => {
              const code = errorCodeOf(failure);
              if (code === 'UNAUTHENTICATED') {
                dispatch({ type: 'BOOTSTRAP_FAILED', error: code });
                return;
              }
              if (mountedRef.current) scheduleAfter(60_000);
            });
        }, delay);
      };
      const arm = (targetExpiresAt: string) => {
        clearRenewTimer();
        if (!mountedRef.current || typeof api.renew !== 'function') return;
        const remainingMs = Date.parse(targetExpiresAt) - Date.now();
        if (!Number.isFinite(remainingMs) || remainingMs <= 60_000) return;
        const delay = Math.min(21_600_000, Math.max(60_000, Math.floor(remainingMs * 0.75)));
        scheduleAfter(delay);
      };
      arm(expiresAt);
    },
    [api, clearRenewTimer]
  );

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    const unsubscribers = [
      signaling.on('ConnectionState', value => {
        if (active) dispatch({ type: 'CONNECTION_STATE', state: value.state });
      }),
      signaling.on('JoinRequested', request => {
        if (
          sessionRef.current?.sessionId === request.sessionId &&
          sessionRef.current.state === 'inviting'
        ) {
          dispatch({ type: 'JOIN_REQUESTED', request });
        }
      }),
      signaling.on('SessionChanged', value => {
        if (value.ownerId !== actorRef.current && value.guestId !== actorRef.current) return;
        const isReconnect =
          sessionRef.current?.sessionId === value.sessionId &&
          sessionRef.current?.state === 'paired' &&
          value.state === 'paired';
        syncSession(value, isReconnect);
        if (value.state === 'paired') syncPending(null);
        dispatch({ type: 'SESSION_CHANGED', session: value });
        if (signaling.observedSessionId !== value.sessionId) {
          void signaling.observe(value.sessionId).catch(failure => {
            dispatch({ type: 'SET_ERROR', error: errorCodeOf(failure) });
          });
        }
      }),
      signaling.on('JoinRequestResolved', value => {
        resolutions.current.set(value.requestId, value.reason);
        while (resolutions.current.size > 32) {
          const oldest = resolutions.current.keys().next().value;
          if (oldest !== undefined) resolutions.current.delete(oldest);
        }
        if (pendingRef.current?.requestId === value.requestId) {
          syncPending(null);
          dispatch({ type: 'PENDING_CLEARED', error: value.reason });
        }
      }),
      signaling.on('ControlSessionExpired', value => {
        if (sessionRef.current?.sessionId === value.sessionId) {
          clearSavedSessionId();
          dispatch({ type: 'SIGNALING_LOST', reason: value.reason });
        }
      }),
      signaling.on('CredentialInvalidated', value => {
        dispatch({ type: 'SIGNALING_LOST', reason: value.reason });
      }),
      signaling.on('UserClosedSession', value => {
        if (sessionRef.current?.sessionId === value.sessionId) {
          clearSavedSessionId();
          onUserCloseRef.current?.();
          syncSession(null);
          syncPending(null);
          dispatch({ type: 'SESSION_CLOSED' });
        }
      })
    ];

    void (async () => {
      try {
        const actor = await api.bootstrap();
        if (!active) return;
        actorRef.current = actor.actorId;
        scheduleRenew(actor.expiresAt);
        await signaling.start();
        if (active) dispatch({ type: 'BOOTSTRAP_READY', actorId: actor.actorId });
        const savedSessionId = readSavedSessionId();
        if (savedSessionId && active) {
          const activeSession =
            typeof api.getCurrentSession === 'function'
              ? await api.getCurrentSession(savedSessionId).catch(() => null)
              : null;
          if (activeSession && activeSession.state === 'paired' && active) {
            syncSession(activeSession, true);
            syncPending(null);
            dispatch({ type: 'SESSION_RESTORED', session: activeSession });
            await signaling.observe(activeSession.sessionId).catch(() => {});
          } else {
            clearSavedSessionId();
          }
        }
      } catch (failure) {
        if (active) dispatch({ type: 'BOOTSTRAP_FAILED', error: errorCodeOf(failure) });
      }
    })();

    return () => {
      active = false;
      mountedRef.current = false;
      clearRenewTimer();
      unsubscribers.forEach(unsubscribe => unsubscribe());
      void signaling.stop();
    };
  }, [api, clearRenewTimer, scheduleRenew, signaling, state.retry, syncPending, syncSession]);

  useEffect(() => {
    const pending = state.pending;
    if (!pending) return;
    const timer = setTimeout(
      () => {
        if (pendingRef.current?.requestId === pending.requestId) {
          syncPending(null);
          dispatch({ type: 'PENDING_CLEARED', error: 'REQUEST_EXPIRED' });
        }
      },
      Math.max(0, Date.parse(pending.expiresAt) - Date.now())
    );
    return () => clearTimeout(timer);
  }, [state.pending, syncPending]);

  useEffect(() => {
    if (!state.session || !state.ready) return;
    const sessionId = state.session.sessionId;
    const timer = setInterval(() => {
      void signaling.heartbeat(sessionId).catch(failure => {
        const code = errorCodeOf(failure);
        if (code === 'SESSION_EXPIRED' || code === 'NOT_A_MEMBER') {
          clearSavedSessionId();
          dispatch({ type: 'SIGNALING_LOST', reason: code });
        } else if (code === 'UNAUTHENTICATED') {
          dispatch({ type: 'BOOTSTRAP_FAILED', error: code });
        } else if (signaling.canSignal) {
          void signaling.probeHeartbeat(sessionId).catch(() => {});
        }
      });
    }, 20000);
    return () => clearInterval(timer);
  }, [state.session, state.ready, signaling]);

  useEffect(() => {
    if (!state.ready || !state.actorId || !startupInvite || usedStartupInvite.current) return;
    usedStartupInvite.current = true;
    if (startupInvite.code) void joinRef.current(startupInvite.code);
  }, [state.ready, state.actorId, startupInvite]);

  const run = useCallback(async (action: () => Promise<void>) => {
    dispatch({ type: 'SET_BUSY', busy: true });
    dispatch({ type: 'SET_ERROR', error: '' });
    try {
      await action();
    } catch (failure) {
      dispatch({ type: 'SET_ERROR', error: errorCodeOf(failure) });
    } finally {
      dispatch({ type: 'SET_BUSY', busy: false });
    }
  }, []);

  async function create() {
    await run(async () => {
      const created = await api.create(label.trim() || defaultDeviceLabel, state.directJoin);
      syncSession(created.session);
      dispatch({
        type: 'SESSION_CREATED',
        session: created.session,
        invitation: created.invitation
      });
      await signaling.observe(created.session.sessionId);
    });
  }

  async function join(code: string) {
    if (joining.current || sessionRef.current || pendingRef.current) return;
    joining.current = true;
    dispatch({ type: 'SET_BUSY', busy: true });
    dispatch({ type: 'SET_ERROR', error: '' });
    dispatch({ type: 'SET_RETRY_INVITE', code: null });
    try {
      const result = await api.join(code, label.trim() || defaultDeviceLabel);
      if ('session' in result && result.session) {
        syncSession(result.session);
        dispatch({ type: 'SESSION_PAIRED', session: result.session });
        await signaling.observe(result.session.sessionId);
        return;
      }
      const request = result as JoinRequestView;
      const resolved = resolutions.current.get(request.requestId);
      if (resolved) {
        dispatch({ type: 'SET_ERROR', error: resolved });
        return;
      }
      if (isPaired()) return;
      syncPending(request);
      dispatch({ type: 'JOIN_PENDING', request });
    } catch (failure) {
      const reason = errorCodeOf(failure);
      dispatch({ type: 'SET_ERROR', error: reason });
      if (reason === 'NETWORK_ERROR' || reason === 'SIGNALING_UNAVAILABLE') {
        dispatch({ type: 'SET_RETRY_INVITE', code });
      }
    } finally {
      joining.current = false;
      dispatch({ type: 'SET_BUSY', busy: false });
    }
  }

  async function approve(request: JoinRequestView) {
    await run(async () => {
      const paired = await api.approve(request.sessionId, request.requestId);
      syncSession(paired);
      syncPending(null);
      dispatch({ type: 'SESSION_PAIRED', session: paired });
    });
  }

  async function reject(request: JoinRequestView) {
    await run(async () => {
      await api.reject(request.sessionId, request.requestId);
      dispatch({ type: 'JOIN_REQUEST_REMOVED', requestId: request.requestId });
    });
  }

  async function refresh() {
    if (!state.session) return;
    const sessionId = state.session.sessionId;
    await run(async () => {
      dispatch({
        type: 'INVITATION_REFRESHED',
        invitation: await api.refreshInvitation(sessionId)
      });
    });
  }

  const close = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    clearSavedSessionId();
    onUserCloseRef.current?.();
    syncSession(null);
    syncPending(null);
    dispatch({ type: 'SESSION_CLOSED' });
    if (current.ownerId === actorRef.current) {
      await run(() => api.close(current.sessionId));
    }
  }, [api, run, syncPending, syncSession]);

  useEffect(() => {
    joinRef.current = join;
  });

  useEffect(() => {
    if (!onRequestCloseRef) return;
    onRequestCloseRef.current = close;
    return () => {
      onRequestCloseRef.current = null;
    };
  }, [onRequestCloseRef, close]);

  async function resetControl() {
    await run(async () => {
      clearRenewTimer();
      clearSavedSessionId();
      await signaling.resetControl();
      sessionRef.current = null;
      syncPending(null);
      dispatch({ type: 'CONTROL_RESET_PREPARED' });
      onControlReset?.();
      const actor = await api.bootstrap();
      actorRef.current = actor.actorId;
      scheduleRenew(actor.expiresAt);
      await signaling.start();
      dispatch({ type: 'CONTROL_RESET_COMPLETE', actorId: actor.actorId });
    });
  }

  const setDirectJoin = useCallback(
    (directJoin: boolean) => dispatch({ type: 'SET_DIRECT_JOIN', directJoin }),
    []
  );
  const setManualCode = useCallback(
    (manualCode: string) => dispatch({ type: 'SET_MANUAL_CODE', manualCode }),
    []
  );
  const retryConnection = useCallback(() => dispatch({ type: 'INCREMENT_RETRY' }), []);

  return {
    state: { ...state, scanning, scanPhase, invalidQrWarning, cameraErrorReason },
    camera,
    joining,
    setDirectJoin,
    setManualCode,
    setError,
    retryConnection,
    create,
    join,
    openCamera,
    cancelCamera,
    approve,
    reject,
    refresh,
    resetControl
  };
}
