import { ApiError } from '../pairing/session-client';
import type { Attempt, IceEnvelope, SdpEnvelope } from '../pairing/session-types';
import type { PeerConnectionOptions, ConnectionClock, ConnectionState } from './connection-types';
import {
  directIceServers,
  containsRelay,
  INITIAL_ICE_TIMEOUT,
  DISCONNECT_GRACE,
  RESTART_TIMEOUT
} from './connection-policy';

const defaultClock: ConnectionClock = {
  now: () => Date.now(),
  setTimeout: (callback, delay) => setTimeout(callback, delay),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
};
export class PeerConnectionController {
  private pc?: RTCPeerConnection;
  private channel?: RTCDataChannel;
  private current?: Attempt;
  private epoch?: string;
  private clock: ConnectionClock;
  private configuration: RTCConfiguration;
  private unsubscribers: (() => void)[] = [];
  private state: ConnectionState = 'idle';
  private deadline?: unknown;
  private grace?: unknown;
  private waitSignalRestart?: () => void;
  private waitPeerRestart?: () => void;
  private starting?: Promise<void>;
  private chain: Promise<void> = Promise.resolve();
  private remoteReady = false;
  private candidates: (RTCIceCandidateInit | null)[] = [];
  private opened = false;
  private restartUsed = false;
  private get owner() {
    return this.options.session.actorId === this.options.session.ownerId;
  }
  get peerConnection() {
    return this.pc;
  }
  get connectionState() {
    return this.state;
  }
  get associationEpoch() {
    return this.epoch;
  }
  constructor(private options: PeerConnectionOptions) {
    this.configuration = {
      iceServers: directIceServers(options.iceServers, options.allowTurn ?? false),
      iceTransportPolicy: 'all'
    };
    this.clock = options.clock ?? defaultClock;
    this.unsubscribers = [
      options.signaling.on('AttemptStarted', attempt => this.remoteAttempt(attempt)),
      options.signaling.on('SdpReceived', envelope => {
        void this.acceptSdp(envelope).catch(() => {});
      }),
      options.signaling.on('IceReceived', envelope => {
        void this.acceptIce(envelope).catch(() => {});
      })
    ];
  }
  connect(): Promise<void> {
    if (this.channel?.readyState === 'open' && this.state === 'connected') return Promise.resolve();
    if (this.state === 'closed') return Promise.reject(new ApiError('CONNECTION_CLOSED', 0));
    return (this.starting ??= this.begin().finally(() => {
      this.starting = undefined;
    }));
  }
  private async begin() {
    try {
      if (!this.options.signaling.canSignal) throw new ApiError('CONTROL_UNAVAILABLE', 0);
      if (this.pc?.connectionState === 'closed' || this.state === 'failed') this.resetAssociation();
      this.ensurePc();
      this.setState('negotiating');
      this.setDeadline(INITIAL_ICE_TIMEOUT);
      if (this.owner) await this.offer(false);
    } catch (error) {
      this.fail(this.code(error));
      throw error;
    }
  }
  private ensurePc() {
    if (this.pc) return this.pc;
    const pc = (
      this.options.createPeerConnection ?? (configuration => new RTCPeerConnection(configuration))
    )(this.configuration);
    this.pc = pc;
    pc.addEventListener('icecandidate', event => {
      if (this.pc !== pc || !this.current || this.state === 'closed') return;
      const candidate = (event as RTCPeerConnectionIceEvent).candidate;
      if (!this.options.allowTurn && candidate && containsRelay(candidate.candidate)) {
        this.fail('RELAY_NOT_ALLOWED');
        return;
      }
      const fragment = pc.localDescription?.sdp.match(/^a=ice-ufrag:(.+)$/m)?.[1]?.trim();
      if (candidate?.usernameFragment && fragment && candidate.usernameFragment !== fragment)
        return;
      const envelope: IceEnvelope = {
        sessionId: this.options.session.sessionId,
        attemptId: this.current.attemptId,
        candidate: candidate?.candidate ?? null,
        sdpMid: candidate?.sdpMid ?? null,
        sdpMLineIndex: candidate?.sdpMLineIndex ?? null
      };
      if (this.options.signaling.canSignal)
        void this.options.signaling.relayIce(envelope).catch(error => {
          if (!this.opened) this.fail(this.code(error));
        });
    });
    pc.addEventListener('datachannel', event => {
      if (this.pc !== pc) return;
      try {
        this.bindChannel((event as RTCDataChannelEvent).channel);
      } catch (error) {
        this.fail(this.code(error));
      }
    });
    pc.addEventListener('connectionstatechange', () => {
      if (this.pc === pc) this.nativeState();
    });
    pc.addEventListener('iceconnectionstatechange', () => {
      if (this.pc === pc) this.nativeState();
    });
    // A STUN lookup error is diagnostic only: host candidates can still connect.
    return pc;
  }
  private async offer(restart: boolean) {
    const pc = this.ensurePc();
    const attempt = await this.options.signaling.beginAttempt(this.options.session.sessionId);
    if (!this.isCurrent(pc)) return;
    this.current = attempt;
    this.epoch ??= attempt.attemptId;
    this.remoteReady = false;
    this.candidates = [];
    if (!this.channel) this.bindChannel(pc.createDataChannel('peerdrop.v1', { ordered: true }));
    if (restart) pc.restartIce();
    const offer = await pc.createOffer(restart ? { iceRestart: true } : undefined);
    if (!this.isCurrent(pc)) return;
    await pc.setLocalDescription(offer);
    if (!this.isCurrent(pc)) return;
    await this.options.signaling.relaySdp({
      sessionId: attempt.sessionId,
      attemptId: attempt.attemptId,
      type: 'offer',
      sdp: pc.localDescription?.sdp ?? offer.sdp ?? ''
    });
  }
  private remoteAttempt(attempt: Attempt) {
    if (
      this.owner ||
      this.state === 'closed' ||
      attempt.sessionId !== this.options.session.sessionId
    )
      return;
    if (this.current && attempt.generation <= this.current.generation) return;
    if (
      this.pc?.connectionState === 'closed' ||
      (this.state === 'failed' && this.channel?.readyState !== 'open')
    )
      this.resetAssociation();
    this.ensurePc();
    this.clearSignalWait();
    this.current = attempt;
    this.epoch = attempt.attemptId;
    this.remoteReady = false;
    this.candidates = [];
    this.setState(this.opened ? 'recovering' : 'negotiating');
    this.setDeadline(this.opened ? RESTART_TIMEOUT : INITIAL_ICE_TIMEOUT);
  }
  acceptSdp(envelope: SdpEnvelope): Promise<void> {
    return this.serialize(async () => {
      if (!this.matches(envelope)) return;
      if (envelope.sdp.length > 65536 || new TextEncoder().encode(envelope.sdp).byteLength > 65536)
        throw new ApiError('SDP_TOO_LARGE', 0);
      if (!this.options.allowTurn && containsRelay(envelope.sdp))
        throw new ApiError('RELAY_NOT_ALLOWED', 0);
      if ((this.owner && envelope.type !== 'answer') || (!this.owner && envelope.type !== 'offer'))
        throw new ApiError('SDP_ROLE_INVALID', 0);
      const pc = this.ensurePc();
      await pc.setRemoteDescription({ type: envelope.type, sdp: envelope.sdp });
      if (!this.matches(envelope) || this.pc !== pc) return;
      this.remoteReady = true;
      for (const candidate of this.candidates.splice(0)) await pc.addIceCandidate(candidate);
      if (!this.owner) {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (this.matches(envelope))
          await this.options.signaling.relaySdp({
            sessionId: envelope.sessionId,
            attemptId: envelope.attemptId,
            type: 'answer',
            sdp: pc.localDescription?.sdp ?? answer.sdp ?? ''
          });
      }
    });
  }
  acceptIce(envelope: IceEnvelope): Promise<void> {
    return this.serialize(async () => {
      if (!this.matches(envelope)) return;
      if (
        envelope.candidate &&
        (envelope.candidate.length > 4096 ||
          new TextEncoder().encode(envelope.candidate).byteLength > 4096)
      )
        throw new ApiError('CANDIDATE_TOO_LARGE', 0);
      if (!this.options.allowTurn && envelope.candidate && containsRelay(envelope.candidate))
        throw new ApiError('RELAY_NOT_ALLOWED', 0);
      const candidate: RTCIceCandidateInit | null = envelope.candidate
        ? {
            candidate: envelope.candidate,
            sdpMid: envelope.sdpMid,
            sdpMLineIndex: envelope.sdpMLineIndex
          }
        : null;
      if (!this.remoteReady) {
        if (candidate === null && this.candidates.includes(null)) return;
        if (candidate !== null && this.candidates.filter(value => value !== null).length >= 256)
          throw new ApiError('ICE_QUEUE_LIMIT', 0);
        this.candidates.push(candidate);
        return;
      }
      await this.ensurePc().addIceCandidate(candidate);
    });
  }
  private matches(envelope: { sessionId: string; attemptId: string }) {
    return (
      this.state !== 'closed' &&
      envelope.sessionId === this.options.session.sessionId &&
      envelope.attemptId === this.current?.attemptId
    );
  }
  private isCurrent(pc: RTCPeerConnection) {
    return this.pc === pc && this.state !== 'closed';
  }
  private serialize(work: () => Promise<void>) {
    const next = this.chain.then(work).catch(error => {
      this.fail(this.code(error));
      throw error;
    });
    this.chain = next.catch(() => {});
    return next;
  }
  private bindChannel(channel: RTCDataChannel) {
    if (
      channel.label !== 'peerdrop.v1' ||
      !channel.ordered ||
      channel.maxRetransmits !== null ||
      channel.maxPacketLifeTime !== null
    ) {
      channel.close();
      throw new ApiError('UNSUPPORTED_CHANNEL', 0);
    }
    if (this.channel && this.channel !== channel) {
      const old = this.channel;
      this.channel = undefined;
      try {
        old.close();
      } catch {}
    }
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    const opened = () => {
      if (this.channel !== channel || this.state === 'closed' || !this.epoch) return;
      this.opened = true;
      this.restartUsed = false;
      this.clearTimers();
      this.setState('connected');
      this.options.onChannel(channel, this.epoch);
    };
    channel.addEventListener('open', opened);
    channel.addEventListener('close', () => {
      if (this.channel === channel && this.state !== 'closed') this.fail('CHANNEL_CLOSED');
    });
    channel.addEventListener('error', () => {
      if (this.channel === channel && this.state !== 'closed') this.fail('CHANNEL_ERROR');
    });
    if (channel.readyState === 'open') opened();
  }
  private nativeState() {
    if (!this.pc || this.state === 'closed') return;
    const value = this.pc.connectionState;
    const ice = this.pc.iceConnectionState;
    if (value === 'connected' && (ice === 'connected' || ice === 'completed')) {
      if (this.grace !== undefined) {
        this.clock.clearTimeout(this.grace);
        this.grace = undefined;
      }
      if (this.channel?.readyState === 'open') {
        this.clearTimers();
        this.restartUsed = false;
        this.setState('connected');
      }
      return;
    }
    if (value === 'failed' || ice === 'failed') {
      if (!this.opened) {
        this.fail('ICE_FAILED');
        return;
      }
      this.disconnected();
    } else if (value === 'disconnected' || ice === 'disconnected') this.disconnected();
  }
  private disconnected() {
    if (this.state === 'failed' || this.grace !== undefined || this.restartUsed) return;
    this.setState('recovering');
    this.grace = this.clock.setTimeout(() => {
      this.grace = undefined;
      if (this.state === 'closed' || this.state === 'failed') return;
      if (
        this.pc?.connectionState === 'connected' &&
        (this.pc.iceConnectionState === 'connected' ||
          this.pc.iceConnectionState === 'completed') &&
        this.channel?.readyState === 'open'
      ) {
        this.nativeState();
        return;
      }
      if (this.owner) {
        if (this.options.signaling.canSignal) {
          void this.restartIce().catch(() => {});
          return;
        }
        this.setDeadline(RESTART_TIMEOUT);
        this.clearSignalWait();
        this.waitSignalRestart = this.options.signaling.on('ConnectionState', value => {
          if (value.state !== 'connected' || !this.options.signaling.canSignal) return;
          this.clearSignalWait();
          if (this.state === 'recovering' && !this.restartUsed)
            void this.restartIce().catch(() => {});
        });
      } else if (this.options.signaling.canSignal) {
        this.setDeadline(RESTART_TIMEOUT);
      } else {
        this.clearSignalWait();
        this.waitSignalRestart = this.options.signaling.on('ConnectionState', value => {
          if (value.state !== 'connected' || !this.options.signaling.canSignal) return;
          this.clearSignalWait();
          if (this.state === 'recovering' && this.deadline === undefined)
            this.setDeadline(RESTART_TIMEOUT);
        });
      }
    }, DISCONNECT_GRACE);
  }
  async restartIce() {
    if (!this.owner) throw new ApiError('OWNER_REQUIRED', 403);
    if (this.restartUsed) throw new ApiError('RESTART_LIMIT', 0);
    if (!this.options.signaling.canSignal) {
      const healthy =
        this.pc?.connectionState === 'connected' &&
        ['connected', 'completed'].includes(this.pc.iceConnectionState) &&
        this.channel?.readyState === 'open';
      if (!healthy) this.fail('CONTROL_UNAVAILABLE');
      throw new ApiError('CONTROL_UNAVAILABLE', 0);
    }
    const pc = this.pc;
    this.restartUsed = true;
    this.setState('recovering');
    this.setDeadline(RESTART_TIMEOUT);
    try {
      if (this.options.refreshIceServers && pc) {
        try {
          const refreshed = directIceServers(
            await this.options.refreshIceServers(),
            this.options.allowTurn ?? false
          );
          if (!this.isCurrent(pc) || this.state === 'failed' || this.state === 'closed') return;
          this.configuration = { ...this.configuration, iceServers: refreshed };
          pc.setConfiguration?.(this.configuration);
        } catch {}
      }
      if (pc && (!this.isCurrent(pc) || this.state === 'failed' || this.state === 'closed')) return;
      await this.offer(true);
    } catch (error) {
      const code = this.code(error);
      if ((code === 'PEER_OFFLINE' || code === 'PEER_UNAVAILABLE') && this.opened) {
        this.restartUsed = false;
        this.clearSignalWait();
        this.waitPeerRestart = this.options.signaling.on('SessionChanged', session => {
          if (session.sessionId !== this.options.session.sessionId || session.state !== 'paired')
            return;
          this.clearSignalWait();
          if (this.state === 'recovering' && !this.restartUsed && this.options.signaling.canSignal)
            void this.restartIce().catch(() => {});
        });
        return;
      }
      this.fail(code);
      throw error;
    }
  }
  private setDeadline(milliseconds: number) {
    if (this.deadline !== undefined) this.clock.clearTimeout(this.deadline);
    this.deadline = this.clock.setTimeout(() => {
      this.deadline = undefined;
      this.fail('ICE_TIMEOUT');
    }, milliseconds);
  }
  private clearSignalWait() {
    this.waitSignalRestart?.();
    this.waitSignalRestart = undefined;
    this.waitPeerRestart?.();
    this.waitPeerRestart = undefined;
  }
  private clearTimers() {
    this.clearSignalWait();
    if (this.deadline !== undefined) this.clock.clearTimeout(this.deadline);
    if (this.grace !== undefined) this.clock.clearTimeout(this.grace);
    this.deadline = undefined;
    this.grace = undefined;
  }
  private setState(state: ConnectionState, reason?: string) {
    if (this.state !== state || reason) {
      this.state = state;
      this.options.onState(state, reason);
    }
  }
  private code(error: unknown) {
    return error instanceof ApiError
      ? error.code
      : error instanceof Error && error.message === 'STUN_ONLY'
        ? 'STUN_ONLY'
        : 'CONNECTION_ERROR';
  }
  private fail(reason: string) {
    if (this.state === 'closed' || this.state === 'failed') return;
    this.clearTimers();
    this.setState('failed', reason);
    if (this.channel?.readyState !== 'open') {
      this.channel?.close();
      this.pc?.close();
    }
  }
  private resetAssociation() {
    const pc = this.pc;
    const channel = this.channel;
    this.pc = undefined;
    this.channel = undefined;
    channel?.close();
    pc?.close();
    this.current = undefined;
    this.epoch = undefined;
    this.candidates = [];
    this.remoteReady = false;
    this.opened = false;
    this.restartUsed = false;
  }
  close(reason: string) {
    if (this.state === 'closed') return;
    this.setState('closed', reason);
    this.clearTimers();
    this.unsubscribers.forEach(unsubscribe => unsubscribe());
    this.unsubscribers = [];
    this.resetAssociation();
  }
}
