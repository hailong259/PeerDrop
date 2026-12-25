import { useCallback, useEffect, useRef, useState } from 'react';
import { candidateFaultBoundary } from '../../features/connection/connection-signaling';
import { hasTurnServer, reconnectDelay } from '../../features/connection/connection-policy';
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
  probeChannel?: () => Promise<boolean>;
  isTransferring?: () => boolean;
  /** True while a transfer waits to resume; selects the fast reconnect backoff. */
  hasInterruptedTransfer?: () => boolean;
}

export function usePeerConnection({
  api,
  signaling,
  pair,
  canOffer,
  onPairChange,
  onBeforeClose,
  probeChannel,
  isTransferring,
  hasInterruptedTransfer
}: UsePeerConnectionOptions) {
  const controller = useRef<PeerConnectionController | null>(null);
  const cohort = useRef('');
  const generation = useRef(0);
  const activeChannel = useRef<{ channel: RTCDataChannel; epoch: string } | null>(null);
  const isConnecting = useRef(false);
  const peerRetryCountRef = useRef(0);
  const upgradeProbeCount = useRef(0);
  const lastUpgradeProbeAt = useRef(0);

  const currentPair = useRef(pair);
  const onBeforeCloseRef = useRef(onBeforeClose);
  const probeChannelRef = useRef(probeChannel);
  const isTransferringRef = useRef(isTransferring);
  const hasInterruptedTransferRef = useRef(hasInterruptedTransfer);

  const [transport, setTransport] = useState<ActiveTransport | null>(null);
  const [peerConnection, setPeerConnection] = useState<RTCPeerConnection | null>(null);
  const [hadTransport, setHadTransport] = useState(Boolean(transport));
  const [connection, setConnection] = useState<{
    state: ConnectionState;
    reason?: string;
  }>({ state: 'idle' });
  const [routeType, setRouteType] = useState<ConnectionRouteType>('P2P');
  const [turnConfigured, setTurnConfigured] = useState(false);
  const currentRoute = useRef<ConnectionRouteType>('P2P');

  useEffect(() => {
    currentPair.current = pair;
  }, [pair]);

  useEffect(() => {
    onBeforeCloseRef.current = onBeforeClose;
  }, [onBeforeClose]);

  useEffect(() => {
    probeChannelRef.current = probeChannel;
  }, [probeChannel]);

  useEffect(() => {
    isTransferringRef.current = isTransferring;
  }, [isTransferring]);

  useEffect(() => {
    hasInterruptedTransferRef.current = hasInterruptedTransfer;
  }, [hasInterruptedTransfer]);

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
    const check = async (fromNetworkEvent = false) => {
      if (!controller.current?.peerConnection) return;
      const type = await inspectConnectionRoute(controller.current.peerConnection);
      if (!active) return;
      setRouteType(type);
      if (type === 'TURN') {
        if (fromNetworkEvent) {
          lastUpgradeProbeAt.current = 0;
        } else if (lastUpgradeProbeAt.current === 0) {
          lastUpgradeProbeAt.current = Date.now();
          return;
        }
        if (
          !isTransferringRef.current?.() &&
          currentPair.current?.actorId === currentPair.current?.session.ownerId &&
          upgradeProbeCount.current < 2 &&
          Date.now() - lastUpgradeProbeAt.current >= 60_000
        ) {
          upgradeProbeCount.current++;
          lastUpgradeProbeAt.current = Date.now();
          void controller.current?.probeDirectRouteUpgrade?.();
        }
      }
    };
    void check(false);
    const interval = setInterval(() => {
      void check(false);
    }, 3000);
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    const onNetwork = () => {
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
        void check(true);
      }, 300);
    };
    window.addEventListener('online', onNetwork);
    const netInfo =
      typeof navigator !== 'undefined'
        ? (Reflect.get(navigator, 'connection') as EventTarget | undefined)
        : undefined;
    netInfo?.addEventListener?.('change', onNetwork);
    return () => {
      active = false;
      clearInterval(interval);
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      window.removeEventListener('online', onNetwork);
      netInfo?.removeEventListener?.('change', onNetwork);
    };
  }, [connection.state, peerConnection]);

  const pendingReconnect = useRef<PairState | null>(null);

  const closeConnection = useCallback((cancelActive = false) => {
    isConnecting.current = false;
    pendingReconnect.current = null;
    peerRetryCountRef.current = 0;
    upgradeProbeCount.current = 0;
    lastUpgradeProbeAt.current = 0;
    onBeforeCloseRef.current?.(cancelActive);
    setTransport(null);
    setPeerConnection(null);
    setRouteType('P2P');
    generation.current++;
    cohort.current = '';
    controller.current?.close('USER_CLOSE');
    controller.current = null;
    activeChannel.current = null;
  }, []);

  const handleKeepaliveTimeout = useCallback(() => {
    const current = currentPair.current;
    const ctrl = controller.current;
    if (!current || current.session.state !== 'paired') return;
    if (current.actorId === current.session.ownerId) {
      if (
        ctrl &&
        ctrl.connectionState !== 'failed' &&
        ctrl.connectionState !== 'closed' &&
        signaling.canSignal
      ) {
        void ctrl.restartIce().catch(() => {
          activeChannel.current?.channel.close();
        });
        return;
      }
      activeChannel.current?.channel.close();
      return;
    }
    activeChannel.current?.channel.close();
    if (signaling.canSignal) {
      void signaling.observe(current.session.sessionId).catch(() => {});
    }
  }, [signaling]);

  const startPeerConnection = useCallback(
    (session: SessionView, actorId: string) => {
      const launch = (targetSession: SessionView, targetActorId: string) => {
        const key = `${targetSession.sessionId}:${targetActorId}`;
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
              api.connectionConfig(false)
            ]);
            if (ticket !== generation.current) return;
            setTurnConfigured(hasTurnServer(configuration.iceServers));
            const faults = getTestFaults();
            const activeSignaling = faults?.dropCandidates
              ? candidateFaultBoundary(signaling)
              : signaling;
            let turnRefreshCount = 0;
            const peerCtrl = new PeerConnectionController({
              signaling: activeSignaling,
              session: { ...targetSession, actorId: targetActorId },
              iceServers: configuration.iceServers,
              allowTurn: true,
              refreshIceServers: async () => {
                const forceRefresh = turnRefreshCount++ > 0;
                const refreshed = forceRefresh
                  ? await api.connectionConfig(true, true)
                  : await api.connectionConfig(true);
                if (ticket === generation.current && hasTurnServer(refreshed.iceServers)) {
                  setTurnConfigured(true);
                }
                return refreshed.iceServers;
              },
              onNetworkChange: () => {
                const probe = probeChannelRef.current;
                if (!probe || ticket !== generation.current) return;
                void probe().then(alive => {
                  if (
                    !alive &&
                    ticket === generation.current &&
                    controller.current === peerCtrl &&
                    peerCtrl.connectionState === 'connected'
                  ) {
                    handleKeepaliveTimeout();
                  }
                });
              },
              onState: (state, reason) => {
                if (ticket === generation.current) {
                  setConnection({ state, reason });
                  setPeerConnection(controller.current?.peerConnection ?? null);
                }
              },
              onChannel: (channel, epoch) => {
                if (ticket === generation.current) {
                  activeChannel.current = { channel, epoch };
                  setTransport({
                    channel,
                    epoch,
                    session: targetSession,
                    actorId: targetActorId
                  });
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
            if (ticket === generation.current) {
              isConnecting.current = false;
              const queued = pendingReconnect.current;
              pendingReconnect.current = null;
              if (
                queued &&
                queued.session.sessionId === targetSession.sessionId &&
                controller.current?.connectionState === 'failed'
              ) {
                launch(queued.session, queued.actorId);
              }
            }
          }
        })();
      };
      launch(session, actorId);
    },
    [api, signaling, closeConnection, handleKeepaliveTimeout]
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
        // Losing the session view (e.g. heartbeat SESSION_EXPIRED) is an interruption, not a
        // user close: dispose without CANCEL so the transfer stays paused and resumable.
        // Explicit closes go through onUserClose -> closeConnection(true).
        onPairChange(null);
        closeConnection(false);
        return;
      }
      onPairChange({ session, actorId });
      if (session.state !== 'paired') return;
      const key = `${session.sessionId}:${actorId}`;
      const isOwner = actorId === session.ownerId;
      if (cohort.current === key) {
        if (!isReconnect) return;
        if (isConnecting.current) {
          pendingReconnect.current = { session, actorId };
          return;
        }
        const currentState = controller.current?.connectionState;
        if (currentState === 'negotiating' || currentState === 'recovering') return;
        const channelOpen = activeChannel.current?.channel.readyState === 'open';
        if (channelOpen && currentState !== 'failed' && currentState !== 'closed') {
          if (!isOwner) return;
          const probe = probeChannelRef.current;
          if (!probe) return;
          const ticket = generation.current;
          const probeCtrl = controller.current;
          const probeEpoch = activeChannel.current?.epoch;
          void probe().then(alive => {
            if (
              !alive &&
              ticket === generation.current &&
              controller.current === probeCtrl &&
              activeChannel.current?.epoch === probeEpoch &&
              controller.current?.connectionState === 'connected' &&
              currentPair.current?.session.sessionId === session.sessionId
            ) {
              startPeerConnection(session, actorId);
            }
          });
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
    const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
    const schedule = () => {
      if (!active || isOffline()) return;
      if (timer !== undefined) clearTimeout(timer);
      const delay = reconnectDelay(
        peerRetryCountRef.current,
        hasInterruptedTransferRef.current?.() ?? false
      );
      timer = setTimeout(() => {
        timer = undefined;
        if (!active || isOffline()) return;
        peerRetryCountRef.current++;
        void retryPeerConnection().finally(() => {
          if (active) schedule();
        });
      }, delay);
    };
    const onOffline = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const triggerNow = () => {
      if (
        !active ||
        isOffline() ||
        (typeof document !== 'undefined' && document.visibilityState === 'hidden')
      ) {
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
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', triggerNow);
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      window.removeEventListener('online', triggerNow);
      window.removeEventListener('offline', onOffline);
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
    turnConfigured,
    currentRoute,
    closeConnection,
    retryPeerConnection,
    handleKeepaliveTimeout,
    sessionChanged
  };
}
