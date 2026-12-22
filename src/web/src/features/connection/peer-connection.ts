import { ApiError } from '../pairing/session-client';
import type { Attempt, IceEnvelope, SdpEnvelope } from '../pairing/session-types';
import type { PeerConnectionOptions, ConnectionClock, ConnectionState } from './connection-types';
import {
  directIceServers,
  containsRelay,
  containsSrflx,
  hasTurnServer,
  stripTurnServers,
  INITIAL_ICE_TIMEOUT,
  DIRECT_ICE_TIMEOUT,
  TURN_ICE_TIMEOUT,
  LOCAL_HEAD_START_MS,
  DISCONNECT_GRACE,
  NETWORK_CHANGE_GRACE,
  RESTART_TIMEOUT,
  RESTART_COOLDOWN_MS,
  MAX_ICE_RESTARTS_PER_PC
} from './connection-policy';
import { inspectConnectionRouteDetails } from './route-inspection';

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
  private directDeadline?: unknown;
  private grace?: unknown;
  private waitSignalRestart?: () => void;
  private waitPeerRestart?: () => void;
  private waitPeerConnect?: () => void;
  private networkUnsubscribers: (() => void)[] = [];
  private starting?: Promise<void>;
  private chain: Promise<void> = Promise.resolve();
  private remoteReady = false;
  private candidates: (RTCIceCandidateInit | null)[] = [];
  private srflxBuffer: IceEnvelope[] = [];
  private srflxTimer?: unknown;
  private endSent = false;
  private opened = false;
  private icePhase: 'direct' | 'turn-fallback';
  private turnAvailable?: boolean;
  private escalating = false;
  private turnLoadPromise?: Promise<void>;
  private upgradeTimer?: unknown;
  private upgrading = false;
  private savedTurnConfig?: RTCConfiguration;
  private restartCount = 0;
  private lastRestartAt = 0;
  private inFlightRestart = false;
  private failedStunUrls = new Set<string>();
  private ignoredIceCandidateErrors = 0;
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
    this.icePhase = hasTurnServer(this.configuration.iceServers ?? []) ? 'turn-fallback' : 'direct';
    if (this.icePhase === 'turn-fallback') this.turnAvailable = true;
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
    this.bindNetworkListeners();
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
      if (this.owner) {
        try {
          await this.offer(false);
          this.scheduleDirectDeadline();
        } catch (error) {
          const code = this.code(error);
          if (code === 'PEER_OFFLINE' || code === 'PEER_UNAVAILABLE') {
            this.waitAndSendInitialOffer();
            return;
          }
          throw error;
        }
      }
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
      if (envelope.candidate === null) {
        this.flushSrflxBuffer();
        this.endSent = true;
        this.sendIceEnvelope(envelope);
        return;
      }
      if (
        containsSrflx(envelope.candidate) &&
        !this.opened &&
        !this.endSent &&
        this.icePhase === 'direct'
      ) {
        this.srflxBuffer.push(envelope);
        if (this.srflxTimer === undefined) {
          this.srflxTimer = this.clock.setTimeout(() => {
            this.srflxTimer = undefined;
            this.flushSrflxBuffer();
          }, LOCAL_HEAD_START_MS);
        }
        return;
      }
      this.sendIceEnvelope(envelope);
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
    pc.addEventListener('icecandidateerror', event => {
      if (this.pc !== pc || this.isTerminal() || this.opened) return;
      const err = event as RTCPeerConnectionIceErrorEvent;
      const code = err.errorCode;
      // RFC 8489/8656: 401 Unauthorized is a normal initial challenge for STUN/TURN auth.
      if (code === 401) return;
      if (![701, 403, 441, 486, 508].includes(code)) return;
      const rawUrl = typeof err.url === 'string' ? err.url.trim().toLowerCase() : '';
      const normUrl = rawUrl.split('?')[0] ?? rawUrl;
      if (!normUrl || !normUrl.startsWith('stun:')) return;
      const configuredStun = this.configuredStunUrls();
      if (!configuredStun.length || !configuredStun.includes(normUrl)) return;
      this.failedStunUrls.add(normUrl);
      if (
        this.canEscalateTurn() &&
        !this.escalating &&
        configuredStun.every(url => this.failedStunUrls.has(url))
      ) {
        void this.escalateToTurnFallback(false);
      }
    });
    return pc;
  }
  private async offer(restart: boolean) {
    const pc = this.ensurePc();
    const attempt = await this.options.signaling.beginAttempt(this.options.session.sessionId);
    if (!this.isCurrent(pc)) return;
    this.activateAttempt(attempt);
    if (!this.channel) this.bindChannel(pc.createDataChannel('peerdrop.v1', { ordered: true }));
    if (restart) pc.restartIce();
    const offer = await pc.createOffer(restart ? { iceRestart: true } : undefined);
    if (!this.isCurrent(pc)) return;
    await pc.setLocalDescription(offer);
    if (!this.isCurrent(pc)) return;
    try {
      await this.options.signaling.relaySdp({
        sessionId: attempt.sessionId,
        attemptId: attempt.attemptId,
        type: 'offer',
        sdp: pc.localDescription?.sdp ?? offer.sdp ?? ''
      });
    } catch (error) {
      if (this.current === attempt) this.current = undefined;
      throw error;
    }
  }
  private waitAndSendInitialOffer() {
    this.waitPeerConnect?.();
    this.waitPeerConnect = this.options.signaling.on('SessionChanged', session => {
      if (session.sessionId !== this.options.session.sessionId || session.state !== 'paired')
        return;
      this.waitPeerConnect?.();
      this.waitPeerConnect = undefined;
      if (this.state === 'negotiating' && !this.current && this.options.signaling.canSignal) {
        this.setDeadline(INITIAL_ICE_TIMEOUT);
        void this.offer(false)
          .then(() => this.scheduleDirectDeadline())
          .catch(err => {
            const retryCode = this.code(err);
            if (retryCode === 'PEER_OFFLINE' || retryCode === 'PEER_UNAVAILABLE') {
              this.waitAndSendInitialOffer();
              return;
            }
            this.fail(retryCode);
          });
      }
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
    this.activateAttempt(attempt);
    this.setState(this.opened ? 'recovering' : 'negotiating');
    this.setDeadline(this.opened ? RESTART_TIMEOUT : INITIAL_ICE_TIMEOUT);
    if (
      this.options.allowTurn &&
      this.icePhase === 'direct' &&
      this.options.refreshIceServers &&
      attempt.generation >= 2
    ) {
      void this.ensureTurnServersLoaded();
    }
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
      if (
        !this.owner &&
        this.options.allowTurn &&
        this.icePhase === 'direct' &&
        this.options.refreshIceServers &&
        ((this.current?.generation ?? 1) >= 2 || containsRelay(envelope.sdp))
      ) {
        await this.ensureTurnServersLoaded();
        if (!this.matches(envelope)) return;
      }
      const pc = this.ensurePc();
      await pc.setRemoteDescription({ type: envelope.type, sdp: envelope.sdp });
      if (!this.matches(envelope) || this.pc !== pc) return;
      this.remoteReady = true;
      for (const candidate of this.candidates.splice(0)) {
        if (!this.matches(envelope) || this.pc !== pc) return;
        await this.tryAddIceCandidate(pc, candidate);
      }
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
      if (
        !this.owner &&
        this.options.allowTurn &&
        this.icePhase === 'direct' &&
        this.options.refreshIceServers &&
        envelope.candidate &&
        containsRelay(envelope.candidate)
      ) {
        await this.ensureTurnServersLoaded();
        if (!this.matches(envelope)) return;
      }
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
      await this.tryAddIceCandidate(this.ensurePc(), candidate);
    });
  }
  private async tryAddIceCandidate(pc: RTCPeerConnection, candidate: RTCIceCandidateInit | null) {
    try {
      await pc.addIceCandidate(candidate);
    } catch {
      this.ignoredIceCandidateErrors++;
    }
  }
  private configuredStunUrls(): string[] {
    const urls: string[] = [];
    for (const server of this.configuration.iceServers ?? []) {
      const list = Array.isArray(server.urls) ? server.urls : [server.urls];
      for (const raw of list) {
        if (typeof raw !== 'string') continue;
        const norm = (raw.trim().toLowerCase().split('?')[0] ?? '').trim();
        if (norm.startsWith('stun:') && !urls.includes(norm)) urls.push(norm);
      }
    }
    return urls;
  }
  private activateAttempt(attempt: Attempt) {
    this.current = attempt;
    // Update epoch while the channel has not opened yet (e.g. initial retries or TURN fallback);
    // once opened, keep the association epoch stable across ICE restarts.
    if (!this.opened || !this.epoch) this.epoch = attempt.attemptId;
    this.remoteReady = false;
    this.candidates = [];
    this.failedStunUrls.clear();
    this.clearSrflxTimer();
    this.endSent = false;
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
      this.restartCount = 0;
      this.inFlightRestart = false;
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
        this.restartCount = 0;
        this.inFlightRestart = false;
        this.setState('connected');
      }
      return;
    }
    if (value === 'failed' || ice === 'failed') {
      if (this.upgrading) {
        this.revertDirectProbe(true);
        return;
      }
      if (!this.opened) {
        if (
          this.owner &&
          this.options.allowTurn &&
          this.icePhase === 'direct' &&
          this.options.refreshIceServers &&
          this.turnAvailable !== false &&
          !this.escalating
        ) {
          void this.escalateToTurnFallback(true);
          return;
        }
        this.fail('ICE_FAILED');
        return;
      }
      if (this.inFlightRestart && this.restartCount < MAX_ICE_RESTARTS_PER_PC) {
        const elapsed = this.clock.now() - this.lastRestartAt;
        this.inFlightRestart = false;
        this.disconnected(elapsed >= RESTART_COOLDOWN_MS ? 0 : RESTART_COOLDOWN_MS - elapsed);
        return;
      }
      if (this.restartCount >= MAX_ICE_RESTARTS_PER_PC) {
        this.inFlightRestart = false;
        this.fail('RESTART_LIMIT');
        return;
      }
      this.disconnected();
    } else if (value === 'disconnected' || ice === 'disconnected') {
      if (this.upgrading) {
        this.revertDirectProbe(true);
        return;
      }
      this.disconnected();
    }
  }
  private disconnected(graceDelay = DISCONNECT_GRACE) {
    if (
      this.state === 'failed' ||
      this.grace !== undefined ||
      this.inFlightRestart ||
      this.restartCount >= MAX_ICE_RESTARTS_PER_PC
    )
      return;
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
          if (
            this.state === 'recovering' &&
            !this.inFlightRestart &&
            this.restartCount < MAX_ICE_RESTARTS_PER_PC
          )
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
    }, graceDelay);
  }
  async probeDirectRouteUpgrade(): Promise<void> {
    if (
      !this.owner ||
      !this.opened ||
      this.state !== 'connected' ||
      this.isTerminal() ||
      !this.options.signaling.canSignal ||
      this.inFlightRestart ||
      this.upgrading
    ) {
      return;
    }
    const pc = this.pc;
    if (!pc) return;
    const previousServers = this.configuration.iceServers ?? [];
    if (!hasTurnServer(previousServers)) return;
    const directServers = stripTurnServers(previousServers);
    if (!directServers.length) return;
    this.savedTurnConfig = this.configuration;
    this.upgrading = true;
    this.inFlightRestart = true;
    try {
      const nextConfig = { ...this.configuration, iceServers: directServers };
      pc.setConfiguration?.(nextConfig);
      this.configuration = nextConfig;
      this.upgradeTimer = this.clock.setTimeout(() => {
        this.upgradeTimer = undefined;
        void this.finishDirectRouteUpgrade();
      }, DIRECT_ICE_TIMEOUT);
      await this.offer(true);
    } catch {
      this.revertDirectProbe(false);
    }
  }
  private clearUpgradeTimer() {
    if (this.upgradeTimer !== undefined) {
      this.clock.clearTimeout(this.upgradeTimer);
      this.upgradeTimer = undefined;
    }
  }
  private revertDirectProbe(reofferIfUnhealthy = true) {
    this.clearUpgradeTimer();
    const saved = this.savedTurnConfig;
    this.savedTurnConfig = undefined;
    this.upgrading = false;
    this.inFlightRestart = false;
    if (!saved || this.isTerminal() || !this.pc) return;
    try {
      this.pc.setConfiguration?.(saved);
      this.configuration = saved;
    } catch {
      // Do not drift this.configuration from actual PC config; recovery will rebuild if unhealthy.
    }
    const unhealthy =
      this.pc.iceConnectionState === 'failed' ||
      this.pc.connectionState === 'failed' ||
      this.pc.iceConnectionState === 'disconnected';
    if (reofferIfUnhealthy && unhealthy && this.channel?.readyState === 'open') {
      this.disconnected(0);
    }
  }
  private async finishDirectRouteUpgrade() {
    if (!this.upgrading) return;
    const pc = this.pc;
    if (!pc || this.isTerminal()) {
      this.clearUpgradeTimer();
      this.savedTurnConfig = undefined;
      this.upgrading = false;
      this.inFlightRestart = false;
      return;
    }
    const iceConnected =
      pc.connectionState === 'connected' &&
      (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');
    const { route, hasSelectedPair } = await inspectConnectionRouteDetails(pc);
    if (!this.upgrading || this.pc !== pc || this.isTerminal()) return;
    if (!iceConnected || !hasSelectedPair || route === 'TURN') {
      this.revertDirectProbe(true);
      return;
    }
    this.clearUpgradeTimer();
    this.savedTurnConfig = undefined;
    this.upgrading = false;
    this.inFlightRestart = false;
    this.icePhase = 'direct';
  }
  async restartIce() {
    if (!this.owner) throw new ApiError('OWNER_REQUIRED', 403);
    if (this.restartCount >= MAX_ICE_RESTARTS_PER_PC) throw new ApiError('RESTART_LIMIT', 0);
    if (!this.options.signaling.canSignal) {
      const healthy =
        this.pc?.connectionState === 'connected' &&
        ['connected', 'completed'].includes(this.pc.iceConnectionState) &&
        this.channel?.readyState === 'open';
      if (!healthy) this.fail('CONTROL_UNAVAILABLE');
      throw new ApiError('CONTROL_UNAVAILABLE', 0);
    }
    const pc = this.pc;
    this.restartCount++;
    this.lastRestartAt = this.clock.now();
    this.inFlightRestart = true;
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
          if (hasTurnServer(refreshed)) {
            this.turnAvailable = true;
            this.icePhase = 'turn-fallback';
          }
          this.configuration = { ...this.configuration, iceServers: refreshed };
          pc.setConfiguration?.(this.configuration);
        } catch {}
      }
      if (pc && (!this.isCurrent(pc) || this.state === 'failed' || this.state === 'closed')) return;
      await this.offer(true);
    } catch (error) {
      const code = this.code(error);
      if ((code === 'PEER_OFFLINE' || code === 'PEER_UNAVAILABLE') && this.opened) {
        this.restartCount = Math.max(0, this.restartCount - 1);
        this.inFlightRestart = false;
        this.clearSignalWait();
        this.waitPeerRestart = this.options.signaling.on('SessionChanged', session => {
          if (session.sessionId !== this.options.session.sessionId || session.state !== 'paired')
            return;
          this.clearSignalWait();
          if (
            this.state === 'recovering' &&
            !this.inFlightRestart &&
            this.restartCount < MAX_ICE_RESTARTS_PER_PC &&
            this.options.signaling.canSignal
          )
            void this.restartIce().catch(() => {});
        });
        return;
      }
      this.inFlightRestart = false;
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
  private bindNetworkListeners() {
    const onNetworkSignal = () => {
      if (!this.opened || this.state === 'closed' || this.state === 'failed') return;
      if (this.state === 'recovering') {
        if (this.grace !== undefined) {
          this.clock.clearTimeout(this.grace);
          this.grace = undefined;
          this.disconnected(NETWORK_CHANGE_GRACE);
          return;
        }
        if (
          this.owner &&
          this.options.signaling.canSignal &&
          this.restartCount < MAX_ICE_RESTARTS_PER_PC &&
          this.clock.now() - this.lastRestartAt >= RESTART_COOLDOWN_MS
        ) {
          this.inFlightRestart = false;
          void this.restartIce().catch(() => {});
        }
        return;
      }
      if (this.state === 'connected') {
        this.options.onNetworkChange?.();
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', onNetworkSignal);
      this.networkUnsubscribers.push(() => {
        if (typeof window.removeEventListener === 'function') {
          window.removeEventListener('online', onNetworkSignal);
        }
      });
    }
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const netInfo = nav ? (Reflect.get(nav, 'connection') as EventTarget | undefined) : undefined;
    if (netInfo && typeof netInfo.addEventListener === 'function') {
      netInfo.addEventListener('change', onNetworkSignal);
      this.networkUnsubscribers.push(() => {
        if (typeof netInfo.removeEventListener === 'function') {
          netInfo.removeEventListener('change', onNetworkSignal);
        }
      });
    }
  }
  private clearSignalWait() {
    this.waitSignalRestart?.();
    this.waitSignalRestart = undefined;
    this.waitPeerRestart?.();
    this.waitPeerRestart = undefined;
    this.waitPeerConnect?.();
    this.waitPeerConnect = undefined;
  }
  private sendIceEnvelope(envelope: IceEnvelope) {
    if (!this.options.signaling.canSignal) return;
    void this.options.signaling.relayIce(envelope).catch(error => {
      if (!this.opened) this.fail(this.code(error));
    });
  }
  private flushSrflxBuffer() {
    if (this.srflxTimer !== undefined) {
      this.clock.clearTimeout(this.srflxTimer);
      this.srflxTimer = undefined;
    }
    if (!this.srflxBuffer.length) return;
    const queued = this.srflxBuffer.splice(0);
    for (const envelope of queued) {
      if (this.state === 'closed' || envelope.attemptId !== this.current?.attemptId) continue;
      this.sendIceEnvelope(envelope);
    }
  }
  private clearSrflxTimer() {
    if (this.srflxTimer !== undefined) {
      this.clock.clearTimeout(this.srflxTimer);
      this.srflxTimer = undefined;
    }
    this.srflxBuffer = [];
  }
  private isTerminal() {
    return this.state === 'closed' || this.state === 'failed';
  }
  private canEscalateTurn() {
    return (
      this.owner &&
      !this.opened &&
      !this.isTerminal() &&
      Boolean(this.options.allowTurn) &&
      this.icePhase === 'direct' &&
      Boolean(this.options.refreshIceServers) &&
      this.turnAvailable !== false
    );
  }
  private scheduleDirectDeadline() {
    this.clearDirectDeadline();
    if (!this.canEscalateTurn()) return;
    this.directDeadline = this.clock.setTimeout(() => {
      this.directDeadline = undefined;
      void this.escalateToTurnFallback(false);
    }, DIRECT_ICE_TIMEOUT);
  }
  private clearDirectDeadline() {
    if (this.directDeadline !== undefined) {
      this.clock.clearTimeout(this.directDeadline);
      this.directDeadline = undefined;
    }
  }
  private applyTurnServersToPc(servers: RTCIceServer[]): boolean {
    this.turnAvailable = true;
    this.icePhase = 'turn-fallback';
    this.configuration = {
      ...this.configuration,
      iceServers: directIceServers(servers, true)
    };
    let recreated = false;
    if (this.pc) {
      try {
        this.pc.setConfiguration?.(this.configuration);
      } catch {
        if (!this.opened) {
          const oldPc = this.pc;
          this.pc = undefined;
          this.channel = undefined;
          oldPc.close();
          this.ensurePc();
          recreated = true;
        }
      }
    }
    return recreated;
  }
  private ensureTurnServersLoaded(): Promise<void> {
    if (
      !this.options.allowTurn ||
      this.icePhase !== 'direct' ||
      !this.options.refreshIceServers ||
      this.turnAvailable === false
    ) {
      return Promise.resolve();
    }
    return (this.turnLoadPromise ??= (async () => {
      try {
        const raw = await this.options.refreshIceServers!();
        if (this.isTerminal()) return;
        if (!hasTurnServer(raw)) {
          this.turnAvailable = false;
          return;
        }
        this.applyTurnServersToPc(raw);
      } catch {
        // Keep current STUN-only configuration if refresh fails transiently.
      } finally {
        this.turnLoadPromise = undefined;
      }
    })());
  }
  private fetchWithTimeout<T>(work: () => Promise<T>, timeoutMs = 4000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const handle = this.clock.setTimeout(
        () => reject(new ApiError('TURN_FETCH_TIMEOUT', 0)),
        timeoutMs
      );
      work().then(
        value => {
          this.clock.clearTimeout(handle);
          resolve(value);
        },
        err => {
          this.clock.clearTimeout(handle);
          reject(err);
        }
      );
    });
  }
  private async escalateToTurnFallback(iceAlreadyFailed = false) {
    if (this.escalating || !this.canEscalateTurn() || !this.options.refreshIceServers) {
      return;
    }
    this.escalating = true;
    this.clearDirectDeadline();
    try {
      let raw: RTCIceServer[];
      try {
        raw = await this.fetchWithTimeout(() => this.options.refreshIceServers!());
      } catch {
        if (!this.opened && !this.isTerminal() && iceAlreadyFailed) this.fail('ICE_FAILED');
        return;
      }
      if (this.opened || this.isTerminal()) return;
      if (!this.options.signaling.canSignal) {
        if (iceAlreadyFailed) {
          this.fail('ICE_FAILED');
        } else {
          this.clearSignalWait();
          this.waitSignalRestart = this.options.signaling.on('ConnectionState', value => {
            if (value.state !== 'connected' || !this.options.signaling.canSignal) return;
            this.clearSignalWait();
            if (!this.opened && !this.isTerminal()) void this.escalateToTurnFallback(false);
          });
        }
        return;
      }
      if (!hasTurnServer(raw)) {
        this.turnAvailable = false;
        if (iceAlreadyFailed) this.fail('ICE_FAILED');
        return;
      }
      if (!this.pc) {
        if (iceAlreadyFailed) this.fail('ICE_FAILED');
        return;
      }
      const recreated = this.applyTurnServersToPc(raw);
      this.setDeadline(TURN_ICE_TIMEOUT);
      await this.offer(!recreated);
    } catch (error) {
      if (!this.opened && !this.isTerminal()) {
        this.fail(iceAlreadyFailed ? 'ICE_FAILED' : this.code(error));
      }
    } finally {
      this.escalating = false;
    }
  }
  private clearTimers() {
    this.clearSignalWait();
    this.clearDirectDeadline();
    this.clearSrflxTimer();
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
    this.clearUpgradeTimer();
    this.upgrading = false;
    this.savedTurnConfig = undefined;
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
    this.failedStunUrls.clear();
    this.ignoredIceCandidateErrors = 0;
    this.clearSrflxTimer();
    this.clearUpgradeTimer();
    this.endSent = false;
    this.remoteReady = false;
    this.opened = false;
    this.escalating = false;
    this.upgrading = false;
    this.savedTurnConfig = undefined;
    this.turnLoadPromise = undefined;
    this.icePhase = hasTurnServer(this.configuration.iceServers ?? []) ? 'turn-fallback' : 'direct';
    this.restartCount = 0;
    this.lastRestartAt = 0;
    this.inFlightRestart = false;
  }
  close(reason: string) {
    if (this.state === 'closed') return;
    this.setState('closed', reason);
    this.clearTimers();
    this.clearUpgradeTimer();
    this.unsubscribers.forEach(unsubscribe => unsubscribe());
    this.unsubscribers = [];
    this.networkUnsubscribers.forEach(unsubscribe => unsubscribe());
    this.networkUnsubscribers = [];
    this.resetAssociation();
  }
}
