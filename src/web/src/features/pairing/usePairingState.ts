import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  clearSavedSessionId,
  readInitialStartupInvite,
  readSavedSessionId,
  writeSavedSessionId
} from './pairing-storage';
import { ApiError, SessionClient } from './session-client';
import type { Invitation, JoinRequestView, SessionView } from './session-types';
import { SignalingClient } from './signalr-client';

export type PairingPhase = 'idle' | 'inviting' | 'pending' | 'paired' | 'closed';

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

interface PairingState {
  actorId: string;
  ready: boolean;
  busy: boolean;
  retry: number;
  phase: PairingPhase;
  session: SessionView | null;
  invitation: Invitation | null;
  pending: JoinRequestView | null;
  requests: JoinRequestView[];
  directJoin: boolean;
  manualCode: string;
  retryInvite: string | null;
  scanning: boolean;
  error: string;
  control: string;
}

type PairingAction =
  | { type: 'CONNECTION_STATE'; state: string }
  | { type: 'BOOTSTRAP_READY'; actorId: string }
  | { type: 'BOOTSTRAP_FAILED'; error: string }
  | { type: 'SESSION_CREATED'; session: SessionView; invitation: Invitation }
  | { type: 'SESSION_CHANGED'; session: SessionView }
  | { type: 'SESSION_RESTORED'; session: SessionView }
  | { type: 'SESSION_PAIRED'; session: SessionView }
  | { type: 'SESSION_CLOSED' }
  | { type: 'CONTROL_RESET_PREPARED' }
  | { type: 'CONTROL_RESET_COMPLETE'; actorId: string }
  | { type: 'SIGNALING_LOST'; reason: string }
  | { type: 'JOIN_REQUESTED'; request: JoinRequestView }
  | { type: 'JOIN_REQUEST_REMOVED'; requestId: string }
  | { type: 'JOIN_PENDING'; request: JoinRequestView }
  | { type: 'PENDING_CLEARED'; error: string }
  | { type: 'INVITATION_REFRESHED'; invitation: Invitation }
  | { type: 'SET_READY'; ready: boolean }
  | { type: 'SET_BUSY'; busy: boolean }
  | { type: 'INCREMENT_RETRY' }
  | { type: 'SET_ERROR'; error: string }
  | { type: 'SET_RETRY_INVITE'; code: string | null }
  | { type: 'SET_DIRECT_JOIN'; directJoin: boolean }
  | { type: 'SET_MANUAL_CODE'; manualCode: string }
  | { type: 'SET_SCANNING'; scanning: boolean };

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : 'REQUEST_FAILED');

function pairingReducer(state: PairingState, action: PairingAction): PairingState {
  switch (action.type) {
    case 'CONNECTION_STATE': {
      const ready = action.state === 'connected';
      const clearNetworkErr =
        ready && (state.error === 'NETWORK_ERROR' || state.error === 'SIGNALING_UNAVAILABLE');
      return {
        ...state,
        control: action.state,
        ready,
        error: clearNetworkErr ? '' : state.error
      };
    }
    case 'BOOTSTRAP_READY':
      return { ...state, actorId: action.actorId, ready: true, error: '' };
    case 'BOOTSTRAP_FAILED':
      return { ...state, error: action.error, ready: false };
    case 'SESSION_CREATED':
      return {
        ...state,
        session: action.session,
        invitation: action.invitation,
        phase: 'inviting'
      };
    case 'SESSION_CHANGED':
      return action.session.state === 'paired'
        ? {
            ...state,
            session: action.session,
            phase: 'paired',
            pending: null,
            requests: [],
            invitation: null
          }
        : { ...state, session: action.session, phase: 'inviting' };
    case 'SESSION_RESTORED':
    case 'SESSION_PAIRED':
      return {
        ...state,
        session: action.session,
        phase: 'paired',
        pending: null,
        requests: [],
        invitation: null
      };
    case 'SESSION_CLOSED':
      return {
        ...state,
        session: null,
        pending: null,
        requests: [],
        invitation: null,
        phase: 'closed'
      };
    case 'CONTROL_RESET_PREPARED':
      return {
        ...state,
        session: null,
        pending: null,
        requests: [],
        invitation: null,
        phase: 'idle'
      };
    case 'CONTROL_RESET_COMPLETE':
      return { ...state, actorId: action.actorId, ready: true, control: 'connected' };
    case 'SIGNALING_LOST':
      return { ...state, ready: false, control: 'unavailable', error: action.reason };
    case 'JOIN_REQUESTED':
      return {
        ...state,
        requests: [
          ...state.requests.filter(item => item.requestId !== action.request.requestId),
          action.request
        ].slice(-3)
      };
    case 'JOIN_REQUEST_REMOVED':
      return {
        ...state,
        requests: state.requests.filter(item => item.requestId !== action.requestId)
      };
    case 'JOIN_PENDING':
      return { ...state, pending: action.request, phase: 'pending' };
    case 'PENDING_CLEARED':
      return { ...state, pending: null, phase: 'idle', error: action.error };
    case 'INVITATION_REFRESHED':
      return { ...state, invitation: action.invitation, requests: [] };
    case 'SET_READY':
      return { ...state, ready: action.ready };
    case 'SET_BUSY':
      return { ...state, busy: action.busy };
    case 'INCREMENT_RETRY':
      return { ...state, retry: state.retry + 1 };
    case 'SET_ERROR':
      return { ...state, error: action.error };
    case 'SET_RETRY_INVITE':
      return { ...state, retryInvite: action.code };
    case 'SET_DIRECT_JOIN':
      return { ...state, directJoin: action.directJoin };
    case 'SET_MANUAL_CODE':
      return { ...state, manualCode: action.manualCode };
    case 'SET_SCANNING':
      return { ...state, scanning: action.scanning };
  }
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
  const [state, dispatch] = useReducer(pairingReducer, startupInvite, initialInvite => ({
    actorId: '',
    ready: false,
    busy: false,
    retry: 0,
    phase: 'idle' as PairingPhase,
    session: null,
    invitation: null,
    pending: null,
    requests: [],
    directJoin: true,
    manualCode: '',
    retryInvite: null,
    scanning: false,
    error: initialInvite && !initialInvite.code ? 'INVITATION_INVALID' : '',
    control: 'connecting'
  }));

  const actorRef = useRef('');
  const sessionRef = useRef<SessionView | null>(null);
  const pendingRef = useRef<JoinRequestView | null>(null);
  const resolutions = useRef(new Map<string, string>());
  const scanner = useRef<AbortController | null>(null);
  const camera = useRef<HTMLVideoElement>(null);
  const joining = useRef(false);
  const usedStartupInvite = useRef(false);
  const onSessionChangeRef = useRef(onSessionChange);
  const onUserCloseRef = useRef(onUserClose);
  const joinRef = useRef<(code: string) => Promise<void>>(async () => {});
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

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has('code')) {
      url.searchParams.delete('code');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    return () => {
      scanner.current?.abort();
    };
  }, []);

  useEffect(() => {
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
            dispatch({ type: 'SET_ERROR', error: codeOf(failure) });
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
        await signaling.start();
        if (active) dispatch({ type: 'BOOTSTRAP_READY', actorId: actor.actorId });
        const savedSessionId = readSavedSessionId();
        if (savedSessionId && active) {
          const activeSession = await api.getCurrentSession(savedSessionId).catch(() => null);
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
        if (active) dispatch({ type: 'BOOTSTRAP_FAILED', error: codeOf(failure) });
      }
    })();

    return () => {
      active = false;
      unsubscribers.forEach(unsubscribe => unsubscribe());
      void signaling.stop();
    };
  }, [api, signaling, state.retry, syncPending, syncSession]);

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
        dispatch({ type: 'BOOTSTRAP_FAILED', error: codeOf(failure) });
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
      dispatch({ type: 'SET_ERROR', error: codeOf(failure) });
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
      const reason = codeOf(failure);
      dispatch({ type: 'SET_ERROR', error: reason });
      if (reason === 'NETWORK_ERROR' || reason === 'SIGNALING_UNAVAILABLE') {
        dispatch({ type: 'SET_RETRY_INVITE', code });
      }
    } finally {
      joining.current = false;
      dispatch({ type: 'SET_BUSY', busy: false });
    }
  }

  async function openCamera() {
    const video = camera.current;
    if (!video || scanner.current || joining.current) return;
    const controlAbort = new AbortController();
    scanner.current = controlAbort;
    dispatch({ type: 'SET_SCANNING', scanning: true });
    dispatch({ type: 'SET_ERROR', error: '' });
    try {
      const { scanInvitation } = await import('./qr-scanner');
      const code = await scanInvitation(video, window.location.origin, controlAbort.signal);
      if (!controlAbort.signal.aborted) await join(code);
    } catch (failure) {
      if (!controlAbort.signal.aborted) {
        dispatch({
          type: 'SET_ERROR',
          error:
            failure instanceof Error && failure.message === 'QR_INVITATION_INVALID'
              ? 'QR_INVITATION_INVALID'
              : 'CAMERA_UNAVAILABLE'
        });
      }
    } finally {
      if (scanner.current === controlAbort) {
        scanner.current = null;
        dispatch({ type: 'SET_SCANNING', scanning: false });
      }
    }
  }

  function cancelCamera() {
    scanner.current?.abort();
    scanner.current = null;
    dispatch({ type: 'SET_SCANNING', scanning: false });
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
      clearSavedSessionId();
      await signaling.resetControl();
      sessionRef.current = null;
      syncPending(null);
      dispatch({ type: 'CONTROL_RESET_PREPARED' });
      onControlReset?.();
      const actor = await api.bootstrap();
      actorRef.current = actor.actorId;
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
  const setError = useCallback((error: string) => dispatch({ type: 'SET_ERROR', error }), []);
  const retryConnection = useCallback(() => dispatch({ type: 'INCREMENT_RETRY' }), []);

  return {
    state,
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
