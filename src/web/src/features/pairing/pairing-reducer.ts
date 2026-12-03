import { ApiError } from './session-client';
import type { Invitation, JoinRequestView, SessionView } from './session-types';

export type PairingPhase = 'idle' | 'inviting' | 'pending' | 'paired' | 'closed';

export interface PairingState {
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
  error: string;
  control: string;
}

export type PairingAction =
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
  | { type: 'SET_MANUAL_CODE'; manualCode: string };

export const errorCodeOf = (error: unknown) =>
  error instanceof ApiError ? error.code : 'REQUEST_FAILED';

export function createInitialPairingState(
  initialInvite: { code?: string | null } | null
): PairingState {
  return {
    actorId: '',
    ready: false,
    busy: false,
    retry: 0,
    phase: 'idle',
    session: null,
    invitation: null,
    pending: null,
    requests: [],
    directJoin: true,
    manualCode: '',
    retryInvite: null,
    error: initialInvite && !initialInvite.code ? 'INVITATION_INVALID' : '',
    control: 'connecting'
  };
}

const TRANSIENT_SIGNALING_ERRORS = new Set([
  'NETWORK_ERROR',
  'SIGNALING_UNAVAILABLE',
  'SIGNALING_ERROR',
  'REQUEST_FAILED',
  'HEARTBEAT_TIMEOUT',
  'CREDENTIAL_ROTATED'
]);

export function pairingReducer(state: PairingState, action: PairingAction): PairingState {
  switch (action.type) {
    case 'CONNECTION_STATE': {
      const ready = action.state === 'connected';
      const clearNetworkErr = ready && TRANSIENT_SIGNALING_ERRORS.has(state.error);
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
  }
}
