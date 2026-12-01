import { useCallback, useEffect, useRef, useState } from 'react';
import { candidateFaultBoundary } from '../../features/connection/connection-signaling';
import type { ConnectionState } from '../../features/connection/connection-types';
import type { PeerConnectionController } from '../../features/connection/peer-connection';
import {
  inspectConnectionRoute,
  type ConnectionRouteType
} from '../../features/connection/route-inspection';
import type { SessionClient } from '../../features/pairing/session-client';
import type { SessionView } from '../../features/pairing/session-types';
import type { SignalingClient } from '../../features/pairing/signalr-client';
import { getTestFaults } from '../test-boundary';

export interface ActiveTransport {
  channel: RTCDataChannel;
  epoch: string;
  session: SessionView;
  actorId: string;
}

export interface PairState {
  session: SessionView;
  actorId: string;
}

interface UsePeerConnectionOptions {
  api: SessionClient;
  signaling: SignalingClient;
  pair: PairState | null;
  canOffer: boolean;
  onPairChange: (pair: PairState | null) => void;
  onBeforeClose?: (cancelActive: boolean) => void;
}

export function usePeerConnection({
  api,
  signaling,
  pair,
  canOffer,
  onPairChange,
  onBeforeClose
}: UsePeerConnectionOptions) {
  const controller = useRef<PeerConnectionController | null>(null);
  const cohort = useRef('');
  const generation = useRef(0);
  const activeChannel = useRef<{ channel: RTCDataChannel; epoch: string } | null>(null);
  const isConnecting = useRef(false);
  const peerRetryCountRef = useRef(0);

  const currentPair = useRef(pair);
  const onBeforeCloseRef = useRef(onBeforeClose);

  const [transport, setTransport] = useState<ActiveTransport | null>(null);
  const [peerConnection, setPeerConnection] = useState<RTCPeerConnection | null>(null);
  const [hadTransport, setHadTransport] = useState(Boolean(transport));
  const [connection, setConnection] = useState<{
    state: ConnectionState;
    reason?: string;
  }>({ state: 'idle' });
  const [routeType, setRouteType] = useState<ConnectionRouteType>('P2P');
  const currentRoute = useRef<ConnectionRouteType>('P2P');

  useEffect(() => {
    currentPair.current = pair;
  }, [pair]);

  useEffect(() => {
    onBeforeCloseRef.current = onBeforeClose;
  }, [onBeforeClose]);

  useEffect(() => {
    currentRoute.current = routeType;
  }, [routeType]);

  const isPaired = pair?.session.state === 'paired';
  if (transport && !hadTransport) {
    setHadTransport(true);
  } else if (!transport && !isPaired && hadTransport) {
    setHadTransport(false);
  }

  useEffect(() => {
    if (connection.state !== 'connected' || !controller.current?.peerConnection) {
      return;
    }
    let active = true;
    const check = async () => {
      if (!controller.current?.peerConnection) return;
      const type = await inspectConnectionRoute(controller.current.peerConnection);
      if (active) setRouteType(type);
    };
    void check();
    const interval = setInterval(() => {
      void check();
    }, 3000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [connection.state]);

  const closeConnection = useCallback((cancelActive = false) => {
    isConnecting.current = false;
    onBeforeCloseRef.current?.(cancelActive);
    setTransport(null);
    setPeerConnection(null);
    generation.current++;
    cohort.current = '';
    controller.current?.close('USER_CLOSE');
    controller.current = null;
    activeChannel.current = null;
  }, []);

  const startPeerConnection = useCallback(
    (session: SessionView, actorId: string) => {
      const key = `${session.sessionId}:${actorId}`;
      closeConnection(false);
      cohort.current = key;
      const ticket = ++generation.current;
      if (typeof RTCPeerConnection !== 'function') {
        setConnection({ state: 'failed', reason: 'UNSUPPORTED_BROWSER' });
        return;
      }
      isConnecting.current = true;
      void (async () => {
        try {
          const [{ PeerConnectionController }, configuration] = await Promise.all([
            import('../../features/connection/peer-connection'),
            api.connectionConfig(true)
          ]);
          if (ticket !== generation.current) return;
          const faults = getTestFaults();
          const activeSignaling = faults?.dropCandidates
            ? candidateFaultBoundary(signaling)
            : signaling;
          const peerCtrl = new PeerConnectionController({
            signaling: activeSignaling,
            session: { ...session, actorId },
            iceServers: configuration.iceServers,
            allowTurn: true,
            refreshIceServers: async () => (await api.connectionConfig(true)).iceServers,
            onState: (state, reason) => {
              if (ticket === generation.current) {
                setConnection({ state, reason });
                setPeerConnection(controller.current?.peerConnection ?? null);
              }
            },
            onChannel: (channel, epoch) => {
              if (ticket === generation.current) {
                activeChannel.current = { channel, epoch };
                setTransport({ channel, epoch, session, actorId });
              }
            }
          });
          controller.current = peerCtrl;
          await peerCtrl.connect();
          if (ticket === generation.current) {
            setPeerConnection(peerCtrl.peerConnection ?? null);
          }
        } catch (error) {
          if (ticket === generation.current) {
            setConnection({
              state: 'failed',
              reason: error instanceof Error ? error.message : 'CONNECTION_ERROR'
            });
          }
        } finally {
          if (ticket === generation.current) isConnecting.current = false;
        }
      })();
    },
    [api, signaling, closeConnection]
  );

  const retryPeerConnection = useCallback(async () => {
    const current = currentPair.current;
    if (
      !current ||
      current.session.state !== 'paired' ||
      !signaling.canSignal ||
      isConnecting.current
    ) {
      return;
    }
    if (current.actorId === current.session.ownerId) {
      startPeerConnection(current.session, current.actorId);
      return;
    }
    try {
      await signaling.observe(current.session.sessionId);
    } catch {
      // ignore observe error; retry scheduler handles backoff
    }
  }, [signaling, startPeerConnection]);

  const sessionChanged = useCallback(
    (session: SessionView | null, actorId: string, isReconnect = false) => {
      if (!session) {
        onPairChange(null);
        closeConnection(true);
        return;
      }
      onPairChange({ session, actorId });
      if (session.state !== 'paired') return;
      const key = `${session.sessionId}:${actorId}`;
      if (cohort.current === key) {
        if (!isReconnect || isConnecting.current) return;
        const currentState = controller.current?.connectionState;
        const channelOpen = activeChannel.current?.channel.readyState === 'open';
        if (channelOpen && currentState !== 'failed' && currentState !== 'closed') {
          return;
        }
      }
      startPeerConnection(session, actorId);
    },
    [onPairChange, closeConnection, startPeerConnection]
  );

  useEffect(() => {
    if (connection.state === 'connected') peerRetryCountRef.current = 0;
  }, [connection.state]);

  useEffect(() => {
    if (
      pair?.session.state !== 'paired' ||
      !hadTransport ||
      connection.state !== 'failed' ||
      !canOffer
    ) {
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const delays = [8000, 15000, 30000];
    const schedule = () => {
      if (!active) return;
      if (timer !== undefined) clearTimeout(timer);
      const delay = delays[Math.min(peerRetryCountRef.current, delays.length - 1)];
      timer = setTimeout(() => {
        timer = undefined;
        if (!active) return;
        peerRetryCountRef.current++;
        void retryPeerConnection().finally(() => {
          if (active) schedule();
        });
      }, delay);
    };
    const triggerNow = () => {
      if (!active || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
        return;
      }
      peerRetryCountRef.current = 0;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      void retryPeerConnection().finally(() => {
        if (active) schedule();
      });
    };
    schedule();
    window.addEventListener('online', triggerNow);
    document.addEventListener('visibilitychange', triggerNow);
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      window.removeEventListener('online', triggerNow);
      document.removeEventListener('visibilitychange', triggerNow);
    };
  }, [
    pair?.session.state,
    pair?.session.sessionId,
    hadTransport,
    connection.state,
    canOffer,
    retryPeerConnection
  ]);

  useEffect(() => () => closeConnection(true), [closeConnection]);

  return {
    controller,
    peerConnection,
    cohort,
    transport,
    hadTransport,
    connection,
    routeType,
    currentRoute,
    closeConnection,
    retryPeerConnection,
    sessionChanged
  };
}
