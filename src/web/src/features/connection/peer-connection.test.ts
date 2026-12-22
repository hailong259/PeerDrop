import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../pairing/session-client';
import { PeerConnectionController } from './peer-connection';
import {
  DIRECT_ICE_TIMEOUT,
  INITIAL_ICE_TIMEOUT,
  LOCAL_HEAD_START_MS,
  TURN_ICE_TIMEOUT
} from './connection-policy';
import type { PeerConnectionOptions, ConnectionState } from './connection-types';
import type { SignalingEvents } from '../pairing/signalr-client';
import type { Attempt, IceEnvelope } from '../pairing/session-types';

const session = {
  sessionId: 'a54da7a2-52e7-4275-8f27-85e859160b94',
  ownerId: 'owner',
  guestId: 'guest',
  actorId: 'owner',
  state: 'paired' as const
};
const attempt: Attempt = {
  sessionId: session.sessionId,
  attemptId: '5fdb7efe-37df-4b5e-959d-10df4b13fa0d',
  generation: 1
};
class SignalBoundary {
  canSignal = true;
  private target = new EventTarget();
  beginAttempt = vi.fn(async () => ({
    ...attempt,
    generation: this.beginAttempt.mock.calls.length,
    attemptId:
      this.beginAttempt.mock.calls.length === 1
        ? attempt.attemptId
        : 'e5d573d2-5210-4d01-82d9-80858ca6a3de'
  }));
  relaySdp = vi.fn(async () => {});
  relayIce = vi.fn(async (_envelope: IceEnvelope) => {});
  on<K extends keyof SignalingEvents>(key: K, callback: (value: SignalingEvents[K]) => void) {
    const fn = (event: Event) => callback((event as CustomEvent).detail);
    this.target.addEventListener(key, fn);
    return () => this.target.removeEventListener(key, fn);
  }
  emit<K extends keyof SignalingEvents>(key: K, value: SignalingEvents[K]) {
    this.target.dispatchEvent(new CustomEvent(key, { detail: value }));
  }
}
class ChannelBoundary extends EventTarget {
  readyState = 'connecting';
  label = 'peerdrop.v1';
  ordered = true;
  maxRetransmits = null;
  maxPacketLifeTime = null;
  close = vi.fn(() => {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  });
  open() {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
}
class RtcBoundary extends EventTarget {
  connectionState = 'new';
  iceConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  channel = new ChannelBoundary();
  createDataChannel = vi.fn(() => this.channel);
  createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'offer' }) as RTCSessionDescriptionInit);
  createAnswer = vi.fn(
    async () => ({ type: 'answer', sdp: 'answer' }) as RTCSessionDescriptionInit
  );
  setLocalDescription = vi.fn(async (value: RTCSessionDescriptionInit) => {
    this.localDescription = value;
  });
  setRemoteDescription = vi.fn(async (value: RTCSessionDescriptionInit) => {
    this.remoteDescription = value;
  });
  addIceCandidate = vi.fn(async (_value?: RTCIceCandidateInit | null) => {});
  setConfiguration = vi.fn((_config?: RTCConfiguration) => {});
  restartIce = vi.fn();
  close = vi.fn(() => {
    this.connectionState = 'closed';
  });
  state(value: string) {
    this.connectionState = value;
    this.dispatchEvent(new Event('connectionstatechange'));
  }
}
function fixture(guest = false) {
  const signaling = new SignalBoundary();
  const rtc = new RtcBoundary();
  const states: ConnectionState[] = [];
  const failures: string[] = [];
  const onChannel = vi.fn();
  const factory = vi.fn(() => rtc as unknown as RTCPeerConnection);
  const options: PeerConnectionOptions = {
    signaling,
    session: { ...session, actorId: guest ? 'guest' : 'owner' },
    iceServers: [{ urls: 'stun:example.invalid:3478' }],
    createPeerConnection: factory,
    onState: (state, reason) => {
      states.push(state);
      if (state === 'failed' && reason) failures.push(reason);
    },
    onChannel
  };
  const controller = new PeerConnectionController(options);
  return { signaling, rtc, states, failures, onChannel, factory, options, controller };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});
describe('direct connection policy', () => {
  it('rejects_turn_configuration', () => {
    const f = fixture();
    expect(
      () =>
        new PeerConnectionController({
          ...f.options,
          iceServers: [{ urls: ['stun:example.invalid', 'turn:relay.invalid'] }]
        })
    ).toThrow('STUN_ONLY');
    expect(f.factory).not.toHaveBeenCalled();
  });
  it('queues_candidates_until_remote_description', async () => {
    const f = fixture();
    await f.controller.connect();
    const candidate: IceEnvelope = {
      sessionId: session.sessionId,
      attemptId: attempt.attemptId,
      candidate: 'candidate:host typ host',
      sdpMid: '0',
      sdpMLineIndex: 0
    };
    await f.controller.acceptIce(candidate);
    expect(f.rtc.addIceCandidate).not.toHaveBeenCalled();
    await f.controller.acceptSdp({ ...attempt, type: 'answer', sdp: 'answer' });
    expect(f.rtc.addIceCandidate).toHaveBeenCalledWith(
      expect.objectContaining({ candidate: candidate.candidate })
    );
  });
  it('drops_stale_attempts', async () => {
    const f = fixture();
    await f.controller.connect();
    await f.controller.acceptSdp({ ...attempt, attemptId: 'stale', type: 'answer', sdp: 'old' });
    await f.controller.acceptIce({
      ...attempt,
      attemptId: 'stale',
      candidate: 'old',
      sdpMid: '0',
      sdpMLineIndex: 0
    });
    expect(f.rtc.setRemoteDescription).not.toHaveBeenCalled();
    await f.controller.acceptSdp({ ...attempt, type: 'answer', sdp: 'current' });
    expect(f.rtc.setRemoteDescription).toHaveBeenCalledOnce();
    expect(f.rtc.addIceCandidate).not.toHaveBeenCalled();
  });
  it('owner_is_only_offerer', async () => {
    const f = fixture(true);
    await f.controller.connect();
    expect(f.signaling.beginAttempt).not.toHaveBeenCalled();
    expect(f.rtc.createOffer).not.toHaveBeenCalled();
    f.signaling.emit('AttemptStarted', attempt);
    await f.controller.acceptSdp({ ...attempt, type: 'offer', sdp: 'owner-offer' });
    expect(f.rtc.createAnswer).toHaveBeenCalledOnce();
    expect(f.signaling.relaySdp).toHaveBeenCalledWith(expect.objectContaining({ type: 'answer' }));
  });
  it('times_out_at_20_seconds', async () => {
    const f = fixture();
    await f.controller.connect();
    await vi.advanceTimersByTimeAsync(19999);
    expect(f.states.at(-1)).toBe('negotiating');
    await vi.advanceTimersByTimeAsync(1);
    expect(f.states.at(-1)).toBe('failed');
  });
  it('disconnect_grace_5_seconds_then_one_restart', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.channel.open();
    f.rtc.state('connected');
    f.rtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(4999);
    expect(f.rtc.restartIce).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.rtc.restartIce).toHaveBeenCalledOnce();
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(2);
    f.rtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(20000);
    expect(f.rtc.restartIce).toHaveBeenCalledOnce();
    expect(f.states.at(-1)).toBe('failed');
  });
  it('stun_unavailable_does_not_alone_mean_ice_failure', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.dispatchEvent(Object.assign(new Event('icecandidateerror'), { errorCode: 701 }));
    expect(f.states.at(-1)).toBe('negotiating');
    f.rtc.channel.open();
    expect(f.states.at(-1)).toBe('connected');
    expect(f.factory).toHaveBeenCalledWith(expect.objectContaining({ iceTransportPolicy: 'all' }));
  });
  it('healthy_channel_survives_signaling_loss_until_explicit_close', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.channel.open();
    f.signaling.canSignal = false;
    f.signaling.emit('ConnectionState', { state: 'disconnected' });
    await f.controller.connect();
    expect(f.rtc.channel.close).not.toHaveBeenCalled();
    expect(f.rtc.close).not.toHaveBeenCalled();
    expect(f.signaling.beginAttempt).toHaveBeenCalledOnce();
    f.controller.close('USER_CANCEL');
    expect(f.rtc.close).toHaveBeenCalledOnce();
    expect(f.states.at(-1)).toBe('closed');
  });
  it('new_restart_requires_authority_without_degrading_a_healthy_channel', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.channel.open();
    f.rtc.iceConnectionState = 'connected';
    f.rtc.state('connected');
    f.signaling.canSignal = false;
    await expect(f.controller.restartIce()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' });
    expect(f.signaling.beginAttempt).toHaveBeenCalledOnce();
    expect(f.rtc.channel.close).not.toHaveBeenCalled();
    expect(f.states.at(-1)).toBe('connected');
  });
  it('reports_the_original_failure_once_when_native_close_follows_timeout', async () => {
    const f = fixture();
    await f.controller.connect();
    await vi.advanceTimersByTimeAsync(20000);
    expect(f.failures).toEqual(['ICE_TIMEOUT']);
  });
  it('checking_ice_does_not_clear_restart_deadline_or_budget', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.channel.open();
    f.rtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    f.rtc.iceConnectionState = 'checking';
    f.rtc.state('connected');
    await vi.advanceTimersByTimeAsync(20000);
    expect(f.states.at(-1)).toBe('failed');
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(2);
  });
  it('queues_full_candidate_budget_plus_one_end_marker', async () => {
    const f = fixture();
    await f.controller.connect();
    for (let i = 0; i < 256; i++)
      await f.controller.acceptIce({
        ...attempt,
        candidate: `candidate:${i} typ host`,
        sdpMid: '0',
        sdpMLineIndex: 0
      });
    await f.controller.acceptIce({
      ...attempt,
      candidate: null,
      sdpMid: null,
      sdpMLineIndex: null
    });
    await f.controller.acceptSdp({ ...attempt, type: 'answer', sdp: 'answer' });
    expect(f.rtc.addIceCandidate).toHaveBeenCalledTimes(257);
  });
  it('rejects_oversized_candidates_before_queueing', async () => {
    const f = fixture();
    await f.controller.connect();
    await expect(
      f.controller.acceptIce({
        ...attempt,
        candidate: 'x'.repeat(4097),
        sdpMid: '0',
        sdpMLineIndex: 0
      })
    ).rejects.toMatchObject({ code: 'CANDIDATE_TOO_LARGE' });
    expect(f.rtc.addIceCandidate).not.toHaveBeenCalled();
  });
  it('rejects_relay_candidate_and_sdp_when_allowTurn_false', async () => {
    const f = fixture();
    await f.controller.connect();
    await expect(
      f.controller.acceptIce({
        ...attempt,
        candidate: 'candidate:1 1 UDP 1 1.2.3.4 1234 typ relay',
        sdpMid: '0',
        sdpMLineIndex: 0
      })
    ).rejects.toMatchObject({ code: 'RELAY_NOT_ALLOWED' });
    await expect(
      f.controller.acceptSdp({
        ...attempt,
        type: 'answer',
        sdp: 'a=candidate:1 1 UDP 1 1.2.3.4 1234 typ relay'
      })
    ).rejects.toMatchObject({ code: 'RELAY_NOT_ALLOWED' });
  });
  it('permits_relay_candidate_and_sdp_when_allowTurn_true', async () => {
    const signaling = new SignalBoundary();
    const rtc = new RtcBoundary();
    const options: PeerConnectionOptions = {
      signaling,
      session: { ...session, actorId: 'owner' },
      iceServers: [{ urls: 'turn:example.invalid:3478', username: 'u', credential: 'p' }],
      allowTurn: true,
      createPeerConnection: () => rtc as unknown as RTCPeerConnection,
      onState: () => {},
      onChannel: () => {}
    };
    const controller = new PeerConnectionController(options);
    await controller.connect();
    await expect(
      controller.acceptSdp({
        ...attempt,
        type: 'answer',
        sdp: 'a=candidate:1 1 UDP 1 1.2.3.4 1234 typ relay'
      })
    ).resolves.not.toThrow();
    await expect(
      controller.acceptIce({
        ...attempt,
        candidate: 'candidate:1 1 UDP 1 1.2.3.4 1234 typ relay',
        sdpMid: '0',
        sdpMLineIndex: 0
      })
    ).resolves.not.toThrow();
    expect(rtc.addIceCandidate).toHaveBeenCalledWith(
      expect.objectContaining({ candidate: 'candidate:1 1 UDP 1 1.2.3.4 1234 typ relay' })
    );
  });
  it('waits_for_signaling_instead_of_failing_when_disconnect_grace_expires_during_signaling_recovery', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.channel.open();
    f.rtc.iceConnectionState = 'connected';
    f.rtc.state('connected');
    f.signaling.canSignal = false;
    f.signaling.emit('ConnectionState', { state: 'reconnecting' });
    f.rtc.iceConnectionState = 'disconnected';
    f.rtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.states.at(-1)).toBe('recovering');
    expect(f.failures).toEqual([]);
    expect(f.rtc.restartIce).not.toHaveBeenCalled();

    f.signaling.canSignal = true;
    f.signaling.emit('ConnectionState', { state: 'connected' });
    await Promise.resolve();
    expect(f.rtc.restartIce).toHaveBeenCalledOnce();
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(2);
  });
  it('recovers_without_ice_restart_if_connection_heals_while_waiting_for_signaling', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.channel.open();
    f.rtc.iceConnectionState = 'connected';
    f.rtc.state('connected');
    f.signaling.canSignal = false;
    f.signaling.emit('ConnectionState', { state: 'reconnecting' });
    f.rtc.iceConnectionState = 'disconnected';
    f.rtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.states.at(-1)).toBe('recovering');

    f.rtc.iceConnectionState = 'connected';
    f.rtc.state('connected');
    expect(f.states.at(-1)).toBe('connected');

    f.signaling.canSignal = true;
    f.signaling.emit('ConnectionState', { state: 'connected' });
    await Promise.resolve();
    expect(f.rtc.restartIce).not.toHaveBeenCalled();
    expect(f.signaling.beginAttempt).toHaveBeenCalledOnce();
  });
  it('keeps_recovering_on_transient_peer_offline_during_restartIce_and_retries_on_SessionChanged', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.channel.open();
    f.rtc.iceConnectionState = 'connected';
    f.rtc.state('connected');
    f.signaling.beginAttempt.mockRejectedValueOnce(new ApiError('PEER_OFFLINE', 409));
    f.rtc.iceConnectionState = 'disconnected';
    f.rtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.resolve();
    expect(f.states.at(-1)).toBe('recovering');
    expect(f.failures).toEqual([]);
    expect(f.rtc.channel.close).not.toHaveBeenCalled();

    f.signaling.emit('SessionChanged', { ...session, guestId: 'guest' });
    await Promise.resolve();
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(3);
  });
  it('waits_for_SessionChanged_on_peer_offline_even_when_channel_is_not_open', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.channel.open();
    f.rtc.iceConnectionState = 'connected';
    f.rtc.state('connected');
    f.rtc.channel.readyState = 'closing';
    f.signaling.beginAttempt.mockRejectedValueOnce(new ApiError('PEER_OFFLINE', 409));
    f.rtc.iceConnectionState = 'disconnected';
    f.rtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.resolve();
    expect(f.states.at(-1)).toBe('recovering');
    expect(f.failures).toEqual([]);

    f.signaling.emit('SessionChanged', { ...session, guestId: 'guest' });
    await Promise.resolve();
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(3);
  });
  it('refreshes_ice_servers_before_ice_restart_when_provider_supplied', async () => {
    const signaling = new SignalBoundary();
    const rtc = new RtcBoundary();
    const freshServers: RTCIceServer[] = [
      { urls: ['turn:fresh.invalid:3478'], username: 'u2', credential: 'p2' }
    ];
    const refreshIceServers = vi.fn(async () => freshServers);
    const controller = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'owner' },
      iceServers: [{ urls: ['turn:old.invalid:3478'], username: 'u1', credential: 'p1' }],
      allowTurn: true,
      refreshIceServers,
      createPeerConnection: () => rtc as unknown as RTCPeerConnection,
      onState: () => {},
      onChannel: () => {}
    });
    await controller.connect();
    rtc.channel.open();
    rtc.iceConnectionState = 'connected';
    rtc.state('connected');
    rtc.iceConnectionState = 'disconnected';
    rtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(rtc.restartIce).toHaveBeenCalledOnce());
    expect(refreshIceServers).toHaveBeenCalledOnce();
    expect(rtc.setConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ iceServers: freshServers })
    );
  });
  it('guest_waits_for_signaling_recovery_before_starting_restart_deadline', async () => {
    const f = fixture(true);
    await f.controller.connect();
    f.signaling.emit('AttemptStarted', attempt);
    f.rtc.dispatchEvent(Object.assign(new Event('datachannel'), { channel: f.rtc.channel }));
    f.rtc.channel.open();
    f.rtc.iceConnectionState = 'connected';
    f.rtc.state('connected');
    f.signaling.canSignal = false;
    f.signaling.emit('ConnectionState', { state: 'reconnecting' });
    f.rtc.iceConnectionState = 'disconnected';
    f.rtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(20000);
    expect(f.states.at(-1)).toBe('recovering');
    expect(f.failures).toEqual([]);

    f.signaling.canSignal = true;
    f.signaling.emit('ConnectionState', { state: 'connected' });
    await vi.advanceTimersByTimeAsync(19999);
    expect(f.states.at(-1)).toBe('recovering');
    await vi.advanceTimersByTimeAsync(1);
    expect(f.states.at(-1)).toBe('failed');
    expect(f.failures).toEqual(['ICE_TIMEOUT']);
  });
  it('allows_up_to_MAX_ICE_RESTARTS_PER_PC_after_cooldown_and_rejects_beyond_limit', async () => {
    const f = fixture();
    await f.controller.connect();
    f.rtc.channel.open();
    f.rtc.iceConnectionState = 'connected';
    f.rtc.state('connected');

    for (let i = 1; i <= 3; i++) {
      await vi.advanceTimersByTimeAsync(3000);
      await f.controller.restartIce();
      expect(f.rtc.restartIce).toHaveBeenCalledTimes(i);
    }
    await expect(f.controller.restartIce()).rejects.toMatchObject({ code: 'RESTART_LIMIT' });
  });
  it('begin_waits_for_SessionChanged_when_peer_offline_instead_of_immediate_failure', async () => {
    const f = fixture();
    f.signaling.beginAttempt.mockRejectedValueOnce(new ApiError('PEER_OFFLINE', 409));

    await f.controller.connect();
    expect(f.states.at(-1)).toBe('negotiating');
    expect(f.failures).toEqual([]);

    f.signaling.emit('SessionChanged', { ...session, guestId: 'guest' });
    await vi.waitFor(() =>
      expect(f.signaling.relaySdp).toHaveBeenCalledWith(expect.objectContaining({ type: 'offer' }))
    );
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(2);
  });
  it('network_online_event_triggers_immediate_restart_after_cooldown_when_recovering', async () => {
    const fakeWin = new EventTarget();
    vi.stubGlobal('window', fakeWin);
    try {
      const f = fixture();
      await f.controller.connect();
      f.rtc.channel.open();
      f.rtc.iceConnectionState = 'connected';
      f.rtc.state('connected');

      f.rtc.iceConnectionState = 'disconnected';
      f.rtc.state('disconnected');
      await vi.advanceTimersByTimeAsync(5000);
      expect(f.rtc.restartIce).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(3000);
      fakeWin.dispatchEvent(new Event('online'));
      await Promise.resolve();
      expect(f.rtc.restartIce).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('direct-first ICE, local head start, and deferred TURN fallback', () => {
  function directFirstFixture(
    guest = false,
    refreshIceServers: () => Promise<RTCIceServer[]> = vi.fn(async () => [
      { urls: ['stun:example.invalid:3478'] },
      { urls: ['turn:turn.invalid:3478'], username: 'u', credential: 'p' }
    ])
  ) {
    const signaling = new SignalBoundary();
    const rtc = new RtcBoundary();
    const states: ConnectionState[] = [];
    const failures: string[] = [];
    const options: PeerConnectionOptions = {
      signaling,
      session: { ...session, actorId: guest ? 'guest' : 'owner' },
      iceServers: [{ urls: ['stun:example.invalid:3478'] }],
      allowTurn: true,
      refreshIceServers,
      createPeerConnection: () => rtc as unknown as RTCPeerConnection,
      onState: (state, reason) => {
        states.push(state);
        if (state === 'failed' && reason) failures.push(reason);
      },
      onChannel: () => {}
    };
    const controller = new PeerConnectionController(options);
    return { signaling, rtc, states, failures, refreshIceServers, options, controller };
  }

  it('defers_turn_fetch_until_DIRECT_ICE_TIMEOUT_and_skips_when_direct_connects_early', async () => {
    const f = directFirstFixture();
    await f.controller.connect();
    expect(f.refreshIceServers).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3000);
    f.rtc.channel.open();
    f.rtc.iceConnectionState = 'connected';
    f.rtc.state('connected');

    await vi.advanceTimersByTimeAsync(INITIAL_ICE_TIMEOUT);
    expect(f.refreshIceServers).not.toHaveBeenCalled();
    expect(f.states.at(-1)).toBe('connected');
  });

  it('escalates_to_turn_fallback_after_7s_when_direct_stalls_and_turn_servers_exist', async () => {
    const turnServers: RTCIceServer[] = [
      { urls: ['stun:example.invalid:3478'] },
      { urls: ['turn:turn.invalid:3478?transport=udp'], username: 'u1', credential: 'c1' }
    ];
    const refreshIceServers = vi.fn(async () => turnServers);
    const f = directFirstFixture(false, refreshIceServers);
    await f.controller.connect();
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(1);
    expect(refreshIceServers).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DIRECT_ICE_TIMEOUT - 1);
    expect(refreshIceServers).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(refreshIceServers).toHaveBeenCalledOnce();
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(2);

    expect(f.rtc.setConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ iceServers: turnServers })
    );
    expect(f.rtc.restartIce).toHaveBeenCalledOnce();

    // Still negotiating within TURN_ICE_TIMEOUT (12s)
    await vi.advanceTimersByTimeAsync(TURN_ICE_TIMEOUT - 1);
    expect(f.states.at(-1)).toBe('negotiating');
    await vi.advanceTimersByTimeAsync(1);
    expect(f.states.at(-1)).toBe('failed');
    expect(f.failures).toEqual(['ICE_TIMEOUT']);
  });

  it('preserves_full_20s_INITIAL_ICE_TIMEOUT_when_refreshIceServers_returns_no_turn_servers', async () => {
    const refreshIceServers = vi.fn(async () => [{ urls: ['stun:example.invalid:3478'] }]);
    const f = directFirstFixture(false, refreshIceServers);
    await f.controller.connect();

    await vi.advanceTimersByTimeAsync(DIRECT_ICE_TIMEOUT);
    expect(refreshIceServers).toHaveBeenCalledOnce();
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(1);
    expect(f.rtc.restartIce).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(INITIAL_ICE_TIMEOUT - DIRECT_ICE_TIMEOUT - 1);
    expect(f.states.at(-1)).toBe('negotiating');
    await vi.advanceTimersByTimeAsync(1);
    expect(f.states.at(-1)).toBe('failed');
    expect(f.failures).toEqual(['ICE_TIMEOUT']);
  });

  it('delays_srflx_candidates_250ms_behind_host_and_flushes_srflx_before_null_end_of_candidates', async () => {
    const f = directFirstFixture();
    await f.controller.connect();

    const emitCand = (candStr: string | null) => {
      f.rtc.dispatchEvent(
        Object.assign(new Event('icecandidate'), {
          candidate: candStr === null ? null : { candidate: candStr, sdpMid: '0', sdpMLineIndex: 0 }
        })
      );
    };

    emitCand('candidate:1 1 udp 2122260223 192.168.1.10 50000 typ host');
    await Promise.resolve();
    expect(f.signaling.relayIce).toHaveBeenCalledTimes(1);

    emitCand('candidate:2 1 udp 1686052607 1.2.3.4 50001 typ srflx raddr 192.168.1.10 rport 50000');
    await vi.advanceTimersByTimeAsync(LOCAL_HEAD_START_MS - 1);
    expect(f.signaling.relayIce).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(f.signaling.relayIce).toHaveBeenCalledTimes(2);
    expect(f.signaling.relayIce).toHaveBeenLastCalledWith(
      expect.objectContaining({ candidate: expect.stringContaining('typ srflx') })
    );

    // Second batch: srflx arrives then null arrives early -> srflx flushes BEFORE null
    f.signaling.relayIce.mockClear();
    emitCand('candidate:3 1 udp 1686052607 1.2.3.4 50002 typ srflx raddr 192.168.1.10 rport 50002');
    emitCand(null);
    await Promise.resolve();
    expect(f.signaling.relayIce.mock.calls.map(c => (c[0] as IceEnvelope).candidate)).toEqual([
      'candidate:3 1 udp 1686052607 1.2.3.4 50002 typ srflx raddr 192.168.1.10 rport 50002',
      null
    ]);
  });

  it('guest_loads_turn_servers_before_createAnswer_when_allowTurn_true_and_attempt_escalates_or_relay_arrives', async () => {
    const turnServers: RTCIceServer[] = [
      { urls: ['stun:example.invalid:3478'] },
      { urls: ['turn:turn.invalid:3478'], username: 'u', credential: 'p' }
    ];
    let setConfigOrder = 0;
    let createAnswerOrder = 0;
    let seq = 0;
    const f = directFirstFixture(true, async () => turnServers);
    f.rtc.setConfiguration = vi.fn(() => {
      setConfigOrder = ++seq;
    });
    f.rtc.createAnswer = vi.fn(async () => {
      createAnswerOrder = ++seq;
      return { type: 'answer', sdp: 'answer' } as RTCSessionDescriptionInit;
    });

    await f.controller.connect();
    const attempt2: Attempt = {
      sessionId: session.sessionId,
      attemptId: 'e5d573d2-5210-4d01-82d9-80858ca6a3de',
      generation: 2
    };
    f.signaling.emit('AttemptStarted', attempt2);
    await f.controller.acceptSdp({
      ...attempt2,
      type: 'offer',
      sdp: 'v=0\r\na=candidate:1 1 udp 1 9.9.9.9 3478 typ relay\r\n'
    });

    expect(setConfigOrder).toBeGreaterThan(0);
    expect(createAnswerOrder).toBeGreaterThan(setConfigOrder);
    expect(f.rtc.setConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ iceServers: turnServers })
    );
  });

  it('guest_still_rejects_RELAY_NOT_ALLOWED_when_allowTurn_false', async () => {
    const f = fixture(true);
    await f.controller.connect();
    f.signaling.emit('AttemptStarted', attempt);
    await expect(
      f.controller.acceptSdp({
        ...attempt,
        type: 'offer',
        sdp: 'a=candidate:1 1 UDP 1 1.2.3.4 1234 typ relay'
      })
    ).rejects.toMatchObject({ code: 'RELAY_NOT_ALLOWED' });
  });

  it('probeDirectRouteUpgrade_reconfigures_direct_servers_and_keeps_channel_open_if_upgrade_fails', async () => {
    const fullServers: RTCIceServer[] = [
      { urls: ['stun:example.invalid:3478'] },
      { urls: ['turn:turn.invalid:3478'], username: 'u', credential: 'p' }
    ];
    const signaling = new SignalBoundary();
    const turnStats = new Map<string, Record<string, unknown>>([
      ['t', { type: 'transport', selectedCandidatePairId: 'p1' }],
      [
        'p1',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          localCandidateId: 'l1',
          remoteCandidateId: 'r1'
        }
      ],
      ['l1', { type: 'local-candidate', candidateType: 'relay' }],
      ['r1', { type: 'remote-candidate', candidateType: 'srflx' }]
    ]);
    const rtc = Object.assign(new RtcBoundary(), {
      getStats: vi.fn(async () => turnStats)
    });
    const failures: string[] = [];
    const controller = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'owner' },
      iceServers: fullServers,
      allowTurn: true,
      createPeerConnection: () => rtc as unknown as RTCPeerConnection,
      onState: (state, reason) => {
        if (state === 'failed' && reason) failures.push(reason);
      },
      onChannel: () => {}
    });

    await controller.connect();
    rtc.channel.open();
    rtc.iceConnectionState = 'connected';
    rtc.state('connected');

    await controller.probeDirectRouteUpgrade();
    expect(rtc.setConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ iceServers: [{ urls: ['stun:example.invalid:3478'] }] })
    );
    expect(rtc.restartIce).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(DIRECT_ICE_TIMEOUT);
    await Promise.resolve();
    expect(rtc.setConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({ iceServers: fullServers })
    );
    expect(rtc.channel.close).not.toHaveBeenCalled();
    expect(failures).toEqual([]);
    expect(controller.connectionState).toBe('connected');
  });

  it('probeDirectRouteUpgrade_reverts_when_ice_is_still_checking_or_no_selected_pair_after_7s', async () => {
    const fullServers: RTCIceServer[] = [
      { urls: ['stun:example.invalid:3478'] },
      { urls: ['turn:turn.invalid:3478'], username: 'u', credential: 'p' }
    ];
    const signaling = new SignalBoundary();
    const emptyStats = new Map<string, Record<string, unknown>>();
    const rtc = Object.assign(new RtcBoundary(), {
      getStats: vi.fn(async () => emptyStats)
    });
    const controller = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'owner' },
      iceServers: fullServers,
      allowTurn: true,
      createPeerConnection: () => rtc as unknown as RTCPeerConnection,
      onState: () => {},
      onChannel: () => {}
    });

    await controller.connect();
    rtc.channel.open();
    rtc.iceConnectionState = 'connected';
    rtc.state('connected');

    await controller.probeDirectRouteUpgrade();
    rtc.iceConnectionState = 'checking';
    await vi.advanceTimersByTimeAsync(DIRECT_ICE_TIMEOUT);
    await Promise.resolve();

    expect(rtc.setConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({ iceServers: fullServers })
    );
    expect(rtc.channel.close).not.toHaveBeenCalled();
  });

  it('probeDirectRouteUpgrade_enters_recovering_when_unhealthy_on_revert', async () => {
    const fullServers: RTCIceServer[] = [
      { urls: ['stun:example.invalid:3478'] },
      { urls: ['turn:turn.invalid:3478'], username: 'u', credential: 'p' }
    ];
    const signaling = new SignalBoundary();
    const rtc = Object.assign(new RtcBoundary(), {
      getStats: vi.fn(async () => new Map<string, Record<string, unknown>>())
    });
    const states: ConnectionState[] = [];
    const controller = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'owner' },
      iceServers: fullServers,
      allowTurn: true,
      createPeerConnection: () => rtc as unknown as RTCPeerConnection,
      onState: state => states.push(state),
      onChannel: () => {}
    });

    await controller.connect();
    rtc.channel.open();
    rtc.iceConnectionState = 'connected';
    rtc.state('connected');

    await controller.probeDirectRouteUpgrade();
    rtc.iceConnectionState = 'failed';
    rtc.state('failed');

    expect(rtc.setConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({ iceServers: fullServers })
    );
    expect(states.at(-1)).toBe('recovering');
  });

  it('escalateToTurnFallback_preserves_20s_timeout_when_refreshIceServers_throws', async () => {
    const refreshIceServers = vi.fn(async () => {
      throw new ApiError('NETWORK_ERROR', 0);
    });
    const f = directFirstFixture(false, refreshIceServers);
    await f.controller.connect();

    await vi.advanceTimersByTimeAsync(DIRECT_ICE_TIMEOUT);
    expect(refreshIceServers).toHaveBeenCalledOnce();
    expect(f.states.at(-1)).toBe('negotiating');
    expect(f.failures).toEqual([]);

    await vi.advanceTimersByTimeAsync(INITIAL_ICE_TIMEOUT - DIRECT_ICE_TIMEOUT - 1);
    expect(f.states.at(-1)).toBe('negotiating');
    await vi.advanceTimersByTimeAsync(1);
    expect(f.states.at(-1)).toBe('failed');
    expect(f.failures).toEqual(['ICE_TIMEOUT']);
  });

  it('guest_recreates_pc_if_setConfiguration_throws_during_turn_load', async () => {
    const turnServers: RTCIceServer[] = [
      { urls: ['stun:example.invalid:3478'] },
      { urls: ['turn:turn.invalid:3478'], username: 'u', credential: 'p' }
    ];
    const rtcs: RtcBoundary[] = [];
    const signaling = new SignalBoundary();
    const controller = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'guest' },
      iceServers: [{ urls: ['stun:example.invalid:3478'] }],
      allowTurn: true,
      refreshIceServers: async () => turnServers,
      createPeerConnection: config => {
        const rtc = new RtcBoundary();
        if (rtcs.length === 0) {
          rtc.setConfiguration = vi.fn(() => {
            throw new DOMException('InvalidModificationError', 'InvalidModificationError');
          });
        }
        Object.assign(rtc, { initialConfig: config });
        rtcs.push(rtc);
        return rtc as unknown as RTCPeerConnection;
      },
      onState: () => {},
      onChannel: () => {}
    });

    await controller.connect();
    expect(rtcs).toHaveLength(1);
    const attempt2: Attempt = { ...attempt, generation: 2 };
    signaling.emit('AttemptStarted', attempt2);
    await controller.acceptSdp({
      ...attempt2,
      type: 'offer',
      sdp: 'v=0\r\na=candidate:1 1 udp 1 9.9.9.9 3478 typ relay\r\n'
    });

    expect(rtcs).toHaveLength(2);
    expect(
      (rtcs[1] as unknown as { initialConfig: RTCConfiguration }).initialConfig.iceServers
    ).toEqual(turnServers);
    expect(rtcs[1]!.createAnswer).toHaveBeenCalledOnce();
  });

  it('begin_retries_when_relaySdp_throws_peer_offline', async () => {
    const f = fixture();
    f.signaling.relaySdp.mockRejectedValueOnce(new ApiError('PEER_OFFLINE', 409));

    await f.controller.connect();
    expect(f.states.at(-1)).toBe('negotiating');
    expect(f.failures).toEqual([]);

    f.signaling.emit('SessionChanged', { ...session, guestId: 'guest' });
    await vi.waitFor(() => expect(f.signaling.relaySdp).toHaveBeenCalledTimes(2));
  });

  it('syncs_channel_epoch_to_turn_fallback_attempt_on_both_owner_and_guest', async () => {
    const turnServers: RTCIceServer[] = [
      { urls: ['stun:example.invalid:3478'] },
      { urls: ['turn:turn.invalid:3478'], username: 'u', credential: 'p' }
    ];
    const signaling = new SignalBoundary();
    const attempt2Id = 'e5d573d2-5210-4d01-82d9-80858ca6a3de';
    signaling.beginAttempt.mockImplementation(async () => {
      const generation = signaling.beginAttempt.mock.calls.length;
      const next: Attempt = {
        sessionId: session.sessionId,
        generation,
        attemptId: generation === 1 ? attempt.attemptId : attempt2Id
      };
      signaling.emit('AttemptStarted', next);
      return next;
    });

    const ownerRtc = new RtcBoundary();
    const guestRtc = new RtcBoundary();
    const ownerChannels: Array<{ channel: RTCDataChannel; epoch: string }> = [];
    const guestChannels: Array<{ channel: RTCDataChannel; epoch: string }> = [];

    const owner = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'owner' },
      iceServers: [{ urls: ['stun:example.invalid:3478'] }],
      allowTurn: true,
      refreshIceServers: async () => turnServers,
      createPeerConnection: () => ownerRtc as unknown as RTCPeerConnection,
      onState: () => {},
      onChannel: (channel, epoch) => ownerChannels.push({ channel, epoch })
    });
    const guest = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'guest' },
      iceServers: [{ urls: ['stun:example.invalid:3478'] }],
      allowTurn: true,
      refreshIceServers: async () => turnServers,
      createPeerConnection: () => guestRtc as unknown as RTCPeerConnection,
      onState: () => {},
      onChannel: (channel, epoch) => guestChannels.push({ channel, epoch })
    });

    await guest.connect();
    await owner.connect();
    await vi.advanceTimersByTimeAsync(DIRECT_ICE_TIMEOUT);
    expect(signaling.beginAttempt).toHaveBeenCalledTimes(2);

    ownerRtc.channel.open();
    guestRtc.dispatchEvent(Object.assign(new Event('datachannel'), { channel: guestRtc.channel }));
    guestRtc.channel.open();

    expect(ownerChannels).toEqual([{ channel: ownerRtc.channel, epoch: attempt2Id }]);
    expect(guestChannels).toEqual([{ channel: guestRtc.channel, epoch: attempt2Id }]);
  });

  it('updates_owner_channel_epoch_when_initial_offer_retries_after_peer_offline', async () => {
    const f = fixture();
    f.signaling.relaySdp.mockRejectedValueOnce(new ApiError('PEER_OFFLINE', 409));

    await f.controller.connect();
    expect(f.signaling.beginAttempt).toHaveBeenCalledTimes(1);

    f.signaling.emit('SessionChanged', { ...session, guestId: 'guest' });
    await vi.waitFor(() => expect(f.signaling.relaySdp).toHaveBeenCalledTimes(2));

    f.rtc.channel.open();
    expect(f.onChannel).toHaveBeenCalledWith(f.rtc.channel, 'e5d573d2-5210-4d01-82d9-80858ca6a3de');
  });

  it('preserves_opened_association_epoch_on_owner_and_guest_across_ice_restart', async () => {
    const signaling = new SignalBoundary();
    signaling.beginAttempt.mockImplementation(async () => {
      const generation = signaling.beginAttempt.mock.calls.length;
      const next: Attempt = {
        sessionId: session.sessionId,
        generation,
        attemptId: generation === 1 ? attempt.attemptId : 'e5d573d2-5210-4d01-82d9-80858ca6a3de'
      };
      signaling.emit('AttemptStarted', next);
      return next;
    });

    const ownerRtc = new RtcBoundary();
    const guestRtc = new RtcBoundary();
    const owner = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'owner' },
      iceServers: [{ urls: ['stun:example.invalid:3478'] }],
      createPeerConnection: () => ownerRtc as unknown as RTCPeerConnection,
      onState: () => {},
      onChannel: () => {}
    });
    const guest = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'guest' },
      iceServers: [{ urls: ['stun:example.invalid:3478'] }],
      createPeerConnection: () => guestRtc as unknown as RTCPeerConnection,
      onState: () => {},
      onChannel: () => {}
    });

    await guest.connect();
    await owner.connect();
    ownerRtc.channel.open();
    ownerRtc.iceConnectionState = 'connected';
    ownerRtc.state('connected');
    guestRtc.dispatchEvent(Object.assign(new Event('datachannel'), { channel: guestRtc.channel }));
    guestRtc.channel.open();
    guestRtc.iceConnectionState = 'connected';
    guestRtc.state('connected');

    expect(owner.associationEpoch).toBe(attempt.attemptId);
    expect(guest.associationEpoch).toBe(attempt.attemptId);

    ownerRtc.iceConnectionState = 'disconnected';
    ownerRtc.state('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    expect(signaling.beginAttempt).toHaveBeenCalledTimes(2);

    expect(owner.associationEpoch).toBe(attempt.attemptId);
    expect(guest.associationEpoch).toBe(attempt.attemptId);
  });

  it('ignores_single_bad_addIceCandidate_and_still_creates_answer', async () => {
    const f = fixture(true);
    f.rtc.addIceCandidate.mockRejectedValueOnce(new Error('bad candidate'));
    await f.controller.connect();
    f.signaling.emit('AttemptStarted', attempt);
    await f.controller.acceptIce({
      sessionId: session.sessionId,
      attemptId: attempt.attemptId,
      candidate: 'candidate:1 1 UDP 2130706431 2001:db8::1 54400 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0
    });
    await f.controller.acceptSdp({
      sessionId: session.sessionId,
      attemptId: attempt.attemptId,
      type: 'offer',
      sdp: 'v=0'
    });
    expect(f.rtc.createAnswer).toHaveBeenCalledOnce();
    expect(f.signaling.relaySdp).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'answer', attemptId: attempt.attemptId })
    );
    expect(f.states.at(-1)).not.toBe('failed');
  });

  it('fails_immediately_with_RESTART_LIMIT_when_ice_fails_after_max_restarts', async () => {
    const reasons: (string | undefined)[] = [];
    const f = fixture();
    const orig = f.controller;
    orig.close('SWAP');
    const signaling = new SignalBoundary();
    const rtc = new RtcBoundary();
    const ctrl = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'owner' },
      iceServers: [{ urls: ['stun:example.invalid:3478'] }],
      createPeerConnection: () => rtc as unknown as RTCPeerConnection,
      onState: (state, reason) => {
        if (state === 'failed') reasons.push(reason);
      },
      onChannel: () => {}
    });
    await ctrl.connect();
    rtc.channel.open();
    rtc.iceConnectionState = 'connected';
    rtc.state('connected');

    for (let i = 0; i < 3; i++) {
      await ctrl.restartIce();
    }
    rtc.iceConnectionState = 'failed';
    rtc.state('failed');
    expect(ctrl.connectionState).toBe('failed');
    expect(reasons).toEqual(['RESTART_LIMIT']);
  });

  it('icecandidateerror_ignores_401_and_fast_fails_only_when_all_stun_urls_fail', async () => {
    const signaling = new SignalBoundary();
    const rtc = new RtcBoundary();
    const refreshIceServers = vi.fn(async () => [
      { urls: ['stun:a.invalid:3478', 'stun:b.invalid:3478'] },
      { urls: ['turn:relay.invalid:3478'], username: 'u', credential: 'c' }
    ]);
    const ctrl = new PeerConnectionController({
      signaling,
      session: { ...session, actorId: 'owner' },
      iceServers: [{ urls: ['stun:a.invalid:3478', 'stun:b.invalid:3478'] }],
      allowTurn: true,
      refreshIceServers,
      createPeerConnection: () => rtc as unknown as RTCPeerConnection,
      onState: () => {},
      onChannel: () => {}
    });
    await ctrl.connect();
    // 401 auth challenge must be ignored
    rtc.dispatchEvent(
      Object.assign(new Event('icecandidateerror'), {
        errorCode: 401,
        url: 'stun:a.invalid:3478'
      })
    );
    rtc.dispatchEvent(
      Object.assign(new Event('icecandidateerror'), {
        errorCode: 401,
        url: 'stun:b.invalid:3478'
      })
    );
    await Promise.resolve();
    expect(refreshIceServers).not.toHaveBeenCalled();

    // Only one of two STUN URLs failed -> wait
    rtc.dispatchEvent(
      Object.assign(new Event('icecandidateerror'), {
        errorCode: 701,
        url: 'stun:a.invalid:3478'
      })
    );
    await Promise.resolve();
    expect(refreshIceServers).not.toHaveBeenCalled();

    // All STUN URLs failed -> escalate early before 7s timeout
    rtc.dispatchEvent(
      Object.assign(new Event('icecandidateerror'), {
        errorCode: 701,
        url: 'stun:b.invalid:3478'
      })
    );
    await vi.waitFor(() => expect(refreshIceServers).toHaveBeenCalledOnce());
    ctrl.close('DONE');
  });
});
