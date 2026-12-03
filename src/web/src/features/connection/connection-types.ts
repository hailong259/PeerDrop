import type { SessionView } from '../pairing/session-types';
import type { SignalingClient } from '../pairing/signalr-client';
export type ConnectionState =
  'idle' | 'negotiating' | 'connected' | 'recovering' | 'failed' | 'closed';
export interface ConnectionClock {
  now(): number;
  setTimeout(callback: () => void, delay: number): unknown;
  clearTimeout(handle: unknown): void;
}
export type ConnectionSignaling = Pick<
  SignalingClient,
  'canSignal' | 'on' | 'beginAttempt' | 'relaySdp' | 'relayIce'
>;
export interface PeerConnectionOptions {
  signaling: ConnectionSignaling;
  session: SessionView & { actorId: string };
  iceServers: RTCIceServer[];
  allowTurn?: boolean;
  refreshIceServers?: () => Promise<RTCIceServer[]>;
  clock?: ConnectionClock;
  createPeerConnection?: (configuration: RTCConfiguration) => RTCPeerConnection;
  onNetworkChange?: () => void;
  onState: (state: ConnectionState, reason?: string) => void;
  onChannel: (channel: RTCDataChannel, epoch: string) => void;
}
