import type { HubConnection } from '@microsoft/signalr';
import { ApiError, SessionClient } from './session-client';
import { HubEvents, HubMethods, parseHubErrorCode, type HubMethodName } from './signalr-contract';
import type {
  Attempt,
  BatchOfferPermit,
  IceEnvelope,
  JoinRequestView,
  SdpEnvelope,
  SessionView,
  TransferPermit
} from './session-types';

export interface SignalingEvents {
  JoinRequested: JoinRequestView;
  JoinRequestResolved: { requestId: string; reason: string };
  SessionChanged: SessionView;
  AttemptStarted: Attempt;
  SdpReceived: SdpEnvelope;
  IceReceived: IceEnvelope;
  FileOfferAuthorized: TransferPermit;
  BatchOfferAuthorized: BatchOfferPermit;
  ControlSessionExpired: { sessionId: string; reason: string };
  UserClosedSession: { sessionId: string };
  CredentialInvalidated: { reason: string };
  ConnectionState: { state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' };
}
const VISIBILITY_HEARTBEAT_TIMEOUT_MS = 4000;
const RECONNECT_BACKOFF_MS = [2000, 5000, 10000, 20000, 30000];
const SIGNALR_KEEPALIVE_MS = 15000;
const SIGNALR_CLIENT_TIMEOUT_MS = 90000;

export class SignalingClient {
  private signalR?: typeof import('@microsoft/signalr');
  private connection?: HubConnection;
  private starting?: Promise<void>;
  private restarting?: Promise<void>;
  private events = new EventTarget();
  private observed?: string;
  private authorityValid = false;
  private latestAttempt?: Attempt;
  private earlySdp: SdpEnvelope[] = [];
  private earlyIce: IceEnvelope[] = [];
  private listenerCounts = new Map<keyof SignalingEvents, number>();
  private unsubscribeRenew: () => void;
  private unsubscribeRenewFailed: () => void;
  private intentionallyStopped = false;
  private invalidated = false;
  private rotatedDuringRenew = false;
  private sessionExpired = false;
  private visibilityBound = false;
  private windowBound = false;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempt = 0;
  private connectSeq = 0;
  private lastRecoverCheckAt = 0;
  private pendingProbe?: Promise<void>;
  constructor(private api: SessionClient) {
    this.unsubscribeRenew = api.onRenewed(async () => {
      this.rotatedDuringRenew = false;
      await this.stop();
      try {
        await this.start();
      } catch {
        if (this.canAutoReconnect()) this.scheduleReconnect();
      }
    });
    this.unsubscribeRenewFailed =
      api.onRenewalFailed?.(() => {
        if (!this.rotatedDuringRenew) return;
        this.rotatedDuringRenew = false;
        this.invalidated = true;
        this.clearReconnectTimer();
        this.authorityValid = false;
        this.emit('CredentialInvalidated', { reason: 'CREDENTIAL_ROTATED' });
        void this.stop();
      }) ?? (() => {});
  }
  get canSignal() {
    return (
      !!this.signalR &&
      this.connection?.state === this.signalR.HubConnectionState.Connected &&
      this.authorityValid
    );
  }
  get observedSessionId() {
    return this.observed;
  }
  clearLatestAttempt(attemptId?: string) {
    if (!attemptId || this.latestAttempt?.attemptId === attemptId) {
      this.latestAttempt = undefined;
    }
  }
  private clearReconnectTimer() {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }
  private canAutoReconnect() {
    return !this.intentionallyStopped && !this.invalidated && !this.sessionExpired;
  }
  private scheduleReconnect() {
    if (!this.canAutoReconnect() || this.reconnectTimer !== undefined) return;
    const baseDelay =
      RECONNECT_BACKOFF_MS[Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)]!;
    const delay = Math.max(250, Math.round(baseDelay * (0.6 + Math.random() * 0.4)));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.canAutoReconnect()) return;
      if (
        this.signalR &&
        this.connection?.state === this.signalR.HubConnectionState.Connected &&
        this.authorityValid
      )
        return;
      void this.start().catch(() => {
        if (this.canAutoReconnect()) this.scheduleReconnect();
      });
    }, delay);
  }
  private checkAndRecover = () => {
    if (!this.canAutoReconnect()) return;
    const now = Date.now();
    if (now - this.lastRecoverCheckAt < 500) return;
    this.lastRecoverCheckAt = now;
    this.reconnectAttempt = 0;
    const states = this.signalR?.HubConnectionState;
    const state = this.connection?.state;
    if (!this.connection || !states || state === states.Disconnected) {
      this.clearReconnectTimer();
      void this.start().catch(() => {
        if (this.canAutoReconnect()) this.scheduleReconnect();
      });
      return;
    }
    if (state === states.Reconnecting) {
      void this.restartFromStale().catch(() => {
        if (this.canAutoReconnect()) this.scheduleReconnect();
      });
      return;
    }
    if (state === states.Connected && this.observed) {
      void this.probeHeartbeat(this.observed).catch(() => {});
    }
  };
  private handleVisibilityChange = () => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    this.checkAndRecover();
  };
  private handleOnline = () => {
    this.lastRecoverCheckAt = 0;
    this.checkAndRecover();
  };
  private handlePageShow = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.checkAndRecover();
  };
  private bindVisibility() {
    if (
      !this.visibilityBound &&
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      this.visibilityBound = true;
    }
    if (
      !this.windowBound &&
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      window.addEventListener('online', this.handleOnline);
      window.addEventListener('pageshow', this.handlePageShow);
      this.windowBound = true;
    }
  }
  private unbindVisibility() {
    if (
      this.visibilityBound &&
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.visibilityBound = false;
    }
    if (
      this.windowBound &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('online', this.handleOnline);
      window.removeEventListener('pageshow', this.handlePageShow);
      this.windowBound = false;
    }
  }
  private restartFromStale() {
    if (this.starting) return this.starting;
    return (this.restarting ??= (async () => {
      this.clearReconnectTimer();
      this.authorityValid = false;
      const previous = this.connection;
      if (previous) {
        this.connection = undefined;
        try {
          await previous.stop();
        } catch {}
      }
      if (!this.canAutoReconnect()) return;
      await this.start();
    })().finally(() => {
      this.restarting = undefined;
    }));
  }
  probeHeartbeat(sessionId: string): Promise<void> {
    if (this.pendingProbe) return this.pendingProbe;
    const run = this.runProbeHeartbeat(sessionId).finally(() => {
      this.pendingProbe = undefined;
    });
    this.pendingProbe = run;
    return run;
  }
  private async runProbeHeartbeat(sessionId: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const probeTimeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new ApiError('HEARTBEAT_TIMEOUT', 0)),
        VISIBILITY_HEARTBEAT_TIMEOUT_MS
      );
    });
    try {
      await Promise.race([this.heartbeat(sessionId), probeTimeout]);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'SIGNALING_ERROR';
      if (
        this.canAutoReconnect() &&
        ['HEARTBEAT_TIMEOUT', 'SIGNALING_ERROR', 'SIGNALING_UNAVAILABLE'].includes(code)
      ) {
        const states = this.signalR?.HubConnectionState;
        const current = this.connection?.state;
        if (states && (current === states.Connected || current === states.Reconnecting)) {
          void this.restartFromStale().catch(() => {
            if (this.canAutoReconnect()) this.scheduleReconnect();
          });
        } else if (!this.connection || !states || current === states.Disconnected) {
          void this.start().catch(() => {
            if (this.canAutoReconnect()) this.scheduleReconnect();
          });
        }
      }
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  on<K extends keyof SignalingEvents>(name: K, listener: (value: SignalingEvents[K]) => void) {
    let active = true;
    const bound = (event: Event) => listener((event as CustomEvent<SignalingEvents[K]>).detail);
    this.events.addEventListener(name, bound);
    this.listenerCounts.set(name, (this.listenerCounts.get(name) ?? 0) + 1);
    const replay = (value: unknown) =>
      queueMicrotask(() => {
        if (active) listener(value as SignalingEvents[K]);
      });
    if (name === 'AttemptStarted' && this.latestAttempt) replay(this.latestAttempt);
    if (name === 'SdpReceived') {
      for (const value of this.earlySdp) replay(value);
      this.earlySdp = [];
    }
    if (name === 'IceReceived') {
      for (const value of this.earlyIce) replay(value);
      this.earlyIce = [];
    }
    return () => {
      active = false;
      this.events.removeEventListener(name, bound);
      this.listenerCounts.set(name, Math.max(0, (this.listenerCounts.get(name) ?? 1) - 1));
    };
  }
  private emit<K extends keyof SignalingEvents>(name: K, value: SignalingEvents[K]) {
    this.events.dispatchEvent(new CustomEvent(name, { detail: value }));
  }
  private state(state: SignalingEvents['ConnectionState']['state']) {
    this.emit('ConnectionState', { state });
  }
  start(): Promise<void> {
    this.intentionallyStopped = false;
    this.invalidated = false;
    this.rotatedDuringRenew = false;
    this.sessionExpired = false;
    this.clearReconnectTimer();
    this.bindVisibility();
    if (
      this.signalR &&
      this.connection?.state === this.signalR.HubConnectionState.Connected &&
      this.authorityValid
    )
      return Promise.resolve();
    return (this.starting ??= this.connect().finally(() => {
      this.starting = undefined;
    }));
  }
  private async connect() {
    if (!this.api.csrfToken) throw new ApiError('AUTH_NOT_READY', 401);
    const seq = ++this.connectSeq;
    const previous = this.connection;
    this.connection = undefined;
    await previous?.stop();
    if (seq !== this.connectSeq || this.intentionallyStopped) return;
    this.state('connecting');
    const signalR = (this.signalR ??= await import('@microsoft/signalr'));
    if (seq !== this.connectSeq || this.intentionallyStopped) return;
    const connection = new signalR.HubConnectionBuilder()
      .withUrl('/hubs/peer', {
        headers: { 'X-CSRF-TOKEN': this.api.csrfToken },
        withCredentials: true
      })
      .withAutomaticReconnect([0, 1000, 2000, 5000, 10000, 15000])
      .configureLogging(signalR.LogLevel.Warning)
      .build();
    connection.keepAliveIntervalInMilliseconds = SIGNALR_KEEPALIVE_MS;
    connection.serverTimeoutInMilliseconds = SIGNALR_CLIENT_TIMEOUT_MS;
    this.connection = connection;
    const receive = <K extends keyof SignalingEvents>(
      name: K,
      handler: (value: SignalingEvents[K]) => void
    ) =>
      connection.on(name, value => {
        if (this.connection === connection) handler(value);
      });
    receive(HubEvents.JoinRequested, value => this.emit('JoinRequested', value));
    connection.on(HubEvents.JoinRequestResolved, (requestId: string, reason: string) => {
      if (this.connection === connection) this.emit('JoinRequestResolved', { requestId, reason });
    });
    receive(HubEvents.SessionChanged, value => {
      this.emit('SessionChanged', value);
    });
    receive(HubEvents.AttemptStarted, value => {
      this.latestAttempt = value;
      this.earlySdp = [];
      this.earlyIce = [];
      this.emit('AttemptStarted', value);
    });
    receive(HubEvents.SdpReceived, value => {
      if (this.listenerCounts.get('SdpReceived')) this.emit('SdpReceived', value);
      else if (this.earlySdp.length < 2) this.earlySdp.push(value);
      else this.backlogFailed(value.sessionId);
    });
    receive(HubEvents.IceReceived, value => {
      if (this.listenerCounts.get('IceReceived')) this.emit('IceReceived', value);
      else if (this.earlyIce.length < 256) this.earlyIce.push(value);
      else this.backlogFailed(value.sessionId);
    });
    receive(HubEvents.FileOfferAuthorized, value => this.emit('FileOfferAuthorized', value));
    receive(HubEvents.BatchOfferAuthorized, value => this.emit('BatchOfferAuthorized', value));
    connection.on(HubEvents.ControlSessionExpired, (sessionId: string, reason: string) => {
      if (this.connection !== connection) return;
      this.sessionExpired = true;
      this.clearReconnectTimer();
      this.authorityValid = false;
      this.emit('ControlSessionExpired', { sessionId, reason });
    });
    connection.on(HubEvents.UserClosedSession, (sessionId: string) => {
      if (this.connection === connection) this.emit('UserClosedSession', { sessionId });
    });
    connection.on(HubEvents.CredentialInvalidated, (reason: string) => {
      if (this.connection !== connection) return;
      if (reason === 'CREDENTIAL_ROTATED' && this.api.isRenewing) {
        this.rotatedDuringRenew = true;
        this.clearReconnectTimer();
        this.authorityValid = false;
        this.state('reconnecting');
        return;
      }
      this.invalidated = true;
      this.clearReconnectTimer();
      this.authorityValid = false;
      this.emit('CredentialInvalidated', { reason });
      void this.stop();
    });
    connection.onreconnecting(() => {
      if (this.connection === connection) {
        this.clearReconnectTimer();
        this.authorityValid = false;
        this.state('reconnecting');
      }
    });
    connection.onreconnected(() => {
      if (this.connection === connection)
        void this.restoreObservation().catch(error => {
          this.authorityValid = false;
          this.state('disconnected');
          if (
            this.canAutoReconnect() &&
            !(error instanceof ApiError && error.code === 'UNAUTHENTICATED')
          )
            this.scheduleReconnect();
        });
    });
    connection.onclose(() => {
      if (this.connection === connection) {
        this.authorityValid = false;
        this.state('disconnected');
        if (this.canAutoReconnect()) this.scheduleReconnect();
      }
    });
    try {
      await connection.start();
      if (seq !== this.connectSeq || this.intentionallyStopped) {
        if (this.connection === connection) this.connection = undefined;
        await connection.stop().catch(() => {});
        return;
      }
      await this.restoreObservation();
      if (seq !== this.connectSeq || this.intentionallyStopped) {
        if (this.connection === connection) this.connection = undefined;
        await connection.stop().catch(() => {});
        return;
      }
    } catch {
      if (seq === this.connectSeq) {
        this.authorityValid = false;
        this.state('disconnected');
      }
      throw new ApiError('SIGNALING_UNAVAILABLE', 0);
    }
  }
  private async restoreObservation() {
    if (this.observed) await this.observe(this.observed);
    this.reconnectAttempt = 0;
    this.clearReconnectTimer();
    this.authorityValid = true;
    this.state('connected');
  }
  private backlogFailed(sessionId: string) {
    this.authorityValid = false;
    this.earlySdp = [];
    this.earlyIce = [];
    this.emit('ControlSessionExpired', { sessionId, reason: 'SIGNALING_BACKLOG_LIMIT' });
  }
  async observe(sessionId: string) {
    const previous = this.observed;
    this.observed = sessionId;
    this.sessionExpired = false;
    try {
      await this.invoke<void>(HubMethods.ObserveSession, sessionId);
      this.authorityValid = true;
    } catch (error) {
      this.observed = previous;
      throw error;
    }
  }
  beginAttempt(sessionId: string) {
    return this.invoke<Attempt>(HubMethods.BeginAttempt, sessionId);
  }
  relaySdp(envelope: SdpEnvelope) {
    return this.invoke<void>(HubMethods.RelaySdp, envelope);
  }
  relayIce(envelope: IceEnvelope) {
    return this.invoke<void>(HubMethods.RelayIce, envelope);
  }
  heartbeat(sessionId: string) {
    return this.invoke<void>(HubMethods.Heartbeat, sessionId);
  }
  authorizeFileOffer(sessionId: string, transferId: string) {
    return this.invoke<TransferPermit>(HubMethods.AuthorizeFileOffer, sessionId, transferId);
  }
  authorizeBatchOffer(sessionId: string, batchId: string) {
    return this.invoke<BatchOfferPermit>(HubMethods.AuthorizeBatchOffer, sessionId, batchId);
  }
  private async invoke<T>(method: HubMethodName, ...args: unknown[]): Promise<T> {
    if (!this.signalR || this.connection?.state !== this.signalR.HubConnectionState.Connected)
      throw new ApiError('SIGNALING_UNAVAILABLE', 0);
    try {
      return await this.connection.invoke<T>(method, ...args);
    } catch (error) {
      const code = parseHubErrorCode(error);
      if (code === 'SESSION_EXPIRED' && this.observed) {
        this.sessionExpired = true;
        this.clearReconnectTimer();
        this.authorityValid = false;
        this.emit('ControlSessionExpired', { sessionId: this.observed, reason: code });
      }
      throw new ApiError(code, 0);
    }
  }
  async stop() {
    this.intentionallyStopped = true;
    this.connectSeq++;
    this.clearReconnectTimer();
    this.unbindVisibility();
    this.authorityValid = false;
    const current = this.connection;
    this.connection = undefined;
    await current?.stop();
    this.state('disconnected');
  }
  async resetControl() {
    await this.stop();
    this.sessionExpired = false;
    this.invalidated = false;
    this.reconnectAttempt = 0;
    this.observed = undefined;
    this.latestAttempt = undefined;
    this.earlySdp = [];
    this.earlyIce = [];
  }
  async dispose() {
    this.unsubscribeRenew();
    this.unsubscribeRenewFailed();
    await this.stop();
  }
}
