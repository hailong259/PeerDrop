import type {
  ActorReply,
  CreateSessionReply,
  Invitation,
  JoinRequestView,
  SessionView
} from './session-types';
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number
  ) {
    super(code);
  }
}
export class SessionClient {
  private token = '';
  private bootstrapInFlight?: Promise<ActorReply>;
  private renewalListeners = new Set<() => Promise<void>>();
  private renewalFailureListeners = new Set<() => void>();
  private renewing = false;
  private cachedTurn: {
    data: { username: string; credential: string; ttlSeconds: number; urls: string[] };
    refreshAfterMs: number;
  } | null = null;
  get csrfToken() {
    return this.token;
  }
  get isRenewing() {
    return this.renewing;
  }
  bootstrap(): Promise<ActorReply> {
    return (this.bootstrapInFlight ??= this.post<ActorReply>('/api/actor', {}, true)
      .then(reply => {
        this.token = reply.csrfToken;
        return reply;
      })
      .finally(() => {
        this.bootstrapInFlight = undefined;
      }));
  }
  create(label = '', directJoin = false) {
    return this.post<CreateSessionReply>('/api/sessions', { label, directJoin });
  }
  join(code: string, label = '') {
    return this.post<JoinRequestView | { session: SessionView }>('/api/join-requests', {
      code,
      label
    });
  }
  approve(sessionId: string, requestId: string) {
    return this.post<SessionView>(
      `/api/sessions/${encodeURIComponent(sessionId)}/requests/${encodeURIComponent(requestId)}/approve`
    );
  }
  reject(sessionId: string, requestId: string) {
    return this.post<void>(
      `/api/sessions/${encodeURIComponent(sessionId)}/requests/${encodeURIComponent(requestId)}/reject`
    );
  }
  refreshInvitation(sessionId: string) {
    return this.post<Invitation>(`/api/sessions/${encodeURIComponent(sessionId)}/invitation`);
  }
  close(sessionId: string) {
    return this.post<void>(`/api/sessions/${encodeURIComponent(sessionId)}/close`);
  }
  async getCurrentSession(sessionId?: string): Promise<SessionView | null> {
    if (!this.token) throw new ApiError('AUTH_NOT_READY', 401);
    let response: Response;
    const url = sessionId
      ? `/api/sessions/current?sessionId=${encodeURIComponent(sessionId)}`
      : '/api/sessions/current';
    try {
      response = await fetch(url, { credentials: 'same-origin' });
    } catch {
      throw new ApiError('NETWORK_ERROR', 0);
    }
    if (response.status === 404) return null;
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const code =
        typeof error.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code)
          ? error.code
          : `HTTP_${response.status}`;
      throw new ApiError(code, response.status);
    }
    const data = await response.json();
    return data.session as SessionView;
  }
  async getTurnCredentials(forceRefresh = false): Promise<{
    username: string;
    credential: string;
    ttlSeconds: number;
    urls: string[];
  } | null> {
    if (!this.token) throw new ApiError('AUTH_NOT_READY', 401);
    if (!forceRefresh && this.cachedTurn && Date.now() < this.cachedTurn.refreshAfterMs) {
      return this.cachedTurn.data;
    }
    let response: Response;
    try {
      response = await fetch('/api/turn-credentials', { credentials: 'same-origin' });
    } catch {
      this.cachedTurn = null;
      return null;
    }
    if (!response.ok) {
      this.cachedTurn = null;
      return null;
    }
    const data = (await response.json()) as {
      username: string;
      credential: string;
      ttlSeconds: number;
      urls: string[];
    };
    const ttlMs = Math.max(0, (data.ttlSeconds ?? 1800) * 1000);
    this.cachedTurn = {
      data,
      refreshAfterMs: Date.now() + Math.floor(ttlMs * 0.8)
    };
    return data;
  }
  async connectionConfig(
    allowTurn = false,
    forceRefresh = false
  ): Promise<{ iceServers: RTCIceServer[]; iceTransportPolicy: 'all'; turnAvailable?: boolean }> {
    if (!this.token) throw new ApiError('AUTH_NOT_READY', 401);
    let response: Response;
    try {
      response = await fetch('/api/connection-config', { credentials: 'same-origin' });
    } catch {
      throw new ApiError('NETWORK_ERROR', 0);
    }
    if (!response.ok) throw new ApiError('CONNECTION_CONFIGURATION_UNAVAILABLE', response.status);
    const configuration = (await response.json()) as {
      iceServers: RTCIceServer[];
      iceTransportPolicy: 'all';
      turnAvailable?: boolean;
    };
    if (configuration.iceTransportPolicy !== 'all' || !Array.isArray(configuration.iceServers))
      throw new ApiError('STUN_ONLY', 0);
    if (allowTurn && configuration.turnAvailable !== false) {
      const turn = await this.getTurnCredentials(forceRefresh);
      if (turn) {
        configuration.iceServers.push({
          urls: turn.urls,
          username: turn.username,
          credential: turn.credential
        });
      }
    }
    return configuration;
  }
  async renew(): Promise<ActorReply> {
    this.renewing = true;
    try {
      const reply = await this.post<ActorReply>('/api/actor/renew');
      this.token = reply.csrfToken;
      for (const listener of this.renewalListeners) await listener();
      return reply;
    } catch (error) {
      for (const listener of this.renewalFailureListeners) listener();
      throw error;
    } finally {
      this.renewing = false;
    }
  }
  onRenewed(listener: () => Promise<void>) {
    this.renewalListeners.add(listener);
    return () => {
      this.renewalListeners.delete(listener);
    };
  }
  onRenewalFailed(listener: () => void) {
    this.renewalFailureListeners.add(listener);
    return () => {
      this.renewalFailureListeners.delete(listener);
    };
  }
  private async post<T>(url: string, body: unknown = {}, bootstrap = false): Promise<T> {
    if (!bootstrap && !this.token) throw new ApiError('AUTH_NOT_READY', 401);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (bootstrap) headers['X-PeerDrop-Bootstrap'] = '1';
    else headers['X-CSRF-TOKEN'] = this.token;
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(body)
      });
    } catch {
      throw new ApiError('NETWORK_ERROR', 0);
    }
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const code =
        typeof error.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code)
          ? error.code
          : `HTTP_${response.status}`;
      throw new ApiError(code, response.status);
    }
    return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
  }
}
