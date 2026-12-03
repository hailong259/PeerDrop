import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = {
  hubState: 0, // Disconnected
  startImpl: vi.fn(async () => {
    mockState.hubState = 2;
  }),
  stopImpl: vi.fn(async () => {
    mockState.hubState = 0;
  }),
  invokeImpl: vi.fn<(method: string, ...args: unknown[]) => Promise<unknown>>(async () => {}),
  handlers: new Map<string, (...args: unknown[]) => void>(),
  oncloseCb: undefined as (() => void) | undefined,
  onreconnectingCb: undefined as (() => void) | undefined,
  onreconnectedCb: undefined as (() => void) | undefined,
  reconnectDelays: undefined as number[] | undefined,
  withUrlOptions: undefined as Record<string, unknown> | undefined
};

vi.mock('@microsoft/signalr', () => {
  const HubConnectionState = {
    Disconnected: 0,
    Connecting: 1,
    Connected: 2,
    Disconnecting: 3,
    Reconnecting: 4
  };
  class FakeBuilder {
    withUrl(_url: string, options?: Record<string, unknown>) {
      mockState.withUrlOptions = options;
      return this;
    }
    withAutomaticReconnect(delays?: number[]) {
      mockState.reconnectDelays = delays;
      return this;
    }
    configureLogging() {
      return this;
    }
    build() {
      return {
        get state() {
          return mockState.hubState;
        },
        on: (name: string, cb: (...args: unknown[]) => void) => {
          mockState.handlers.set(name, cb);
        },
        onreconnecting: (cb: () => void) => {
          mockState.onreconnectingCb = cb;
        },
        onreconnected: (cb: () => void) => {
          mockState.onreconnectedCb = cb;
        },
        onclose: (cb: () => void) => {
          mockState.oncloseCb = cb;
        },
        start: mockState.startImpl,
        stop: mockState.stopImpl,
        invoke: mockState.invokeImpl
      };
    }
  }
  return {
    HubConnectionBuilder: FakeBuilder,
    HttpTransportType: { WebSockets: 1 },
    HubConnectionState,
    LogLevel: { Warning: 3 }
  };
});

import { SignalingClient } from './signalr-client';
import { parseHubErrorCode } from './signalr-contract';
import type { SessionClient } from './session-client';

class FakeDocument extends EventTarget {
  visibilityState: 'visible' | 'hidden' = 'visible';
  hide() {
    this.visibilityState = 'hidden';
    this.dispatchEvent(new Event('visibilitychange'));
  }
  show() {
    this.visibilityState = 'visible';
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

describe('SignalingClient mobile visibility resilience', () => {
  let fakeDoc: FakeDocument;
  let originalDocument: unknown;

  beforeEach(() => {
    mockState.hubState = 0;
    mockState.startImpl.mockReset();
    mockState.startImpl.mockImplementation(async () => {
      mockState.hubState = 2;
    });
    mockState.stopImpl.mockReset();
    mockState.stopImpl.mockImplementation(async () => {
      mockState.hubState = 0;
    });
    mockState.invokeImpl.mockReset();
    mockState.invokeImpl.mockImplementation(async () => {});
    mockState.handlers.clear();
    fakeDoc = new FakeDocument();
    originalDocument = Reflect.get(globalThis, 'document');
    Reflect.set(globalThis, 'document', fakeDoc);
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.set(globalThis, 'document', originalDocument);
  });

  function makeClient() {
    const api = {
      csrfToken: 'csrf-123',
      onRenewed: () => () => {}
    } as unknown as SessionClient;
    return new SignalingClient(api);
  }

  it('configures keepAlive and serverTimeout intervals to match server', async () => {
    const client = makeClient();
    await client.start();
    const conn = Reflect.get(client, 'connection') as {
      keepAliveIntervalInMilliseconds?: number;
      serverTimeoutInMilliseconds?: number;
    };
    expect(conn.keepAliveIntervalInMilliseconds).toBe(15000);
    expect(conn.serverTimeoutInMilliseconds).toBe(90000);
    await client.dispose();
  });

  it('automatically retries in background after onclose and stops when session expires', async () => {
    vi.useFakeTimers();
    const client = makeClient();
    await client.start();
    await client.observe('11111111-1111-4111-8111-111111111111');
    mockState.startImpl.mockClear();

    mockState.hubState = 0;
    mockState.startImpl.mockRejectedValueOnce(new Error('offline'));
    mockState.oncloseCb?.();

    await vi.advanceTimersByTimeAsync(2000);
    expect(mockState.startImpl).toHaveBeenCalledTimes(1);

    mockState.startImpl.mockImplementationOnce(async () => {
      mockState.hubState = 2;
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockState.startImpl).toHaveBeenCalledTimes(2);

    // When ControlSessionExpired fires, background reconnect after close must stop
    mockState.handlers.get('ControlSessionExpired')?.(
      '11111111-1111-4111-8111-111111111111',
      'SESSION_EXPIRED'
    );
    mockState.startImpl.mockClear();
    mockState.hubState = 0;
    mockState.oncloseCb?.();
    await vi.advanceTimersByTimeAsync(30000);
    expect(mockState.startImpl).not.toHaveBeenCalled();

    await client.dispose();
    vi.useRealTimers();
  });

  it('reconnects immediately when window online event fires', async () => {
    const fakeWin = new EventTarget();
    const originalWindow = Reflect.get(globalThis, 'window');
    Reflect.set(globalThis, 'window', fakeWin);
    try {
      const client = makeClient();
      await client.start();
      mockState.startImpl.mockClear();

      mockState.hubState = 0;
      mockState.oncloseCb?.();
      fakeWin.dispatchEvent(new Event('online'));
      await vi.waitFor(() => expect(mockState.startImpl).toHaveBeenCalledTimes(1));
      await client.dispose();
    } finally {
      Reflect.set(globalThis, 'window', originalWindow);
    }
  });

  it('probeHeartbeat restarts stale connection when heartbeat times out', async () => {
    vi.useFakeTimers();
    const client = makeClient();
    await client.start();
    await client.observe('11111111-1111-4111-8111-111111111111');
    mockState.startImpl.mockClear();
    mockState.stopImpl.mockClear();
    mockState.invokeImpl.mockImplementation((method: string) => {
      if (method === 'Heartbeat') return new Promise(() => {});
      return Promise.resolve();
    });

    const expectation = expect(
      client.probeHeartbeat('11111111-1111-4111-8111-111111111111')
    ).rejects.toMatchObject({ code: 'HEARTBEAT_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(4000);
    await expectation;
    await vi.waitFor(() => expect(mockState.startImpl).toHaveBeenCalledTimes(1));
    expect(mockState.stopImpl).toHaveBeenCalled();
    await client.dispose();
    vi.useRealTimers();
  });

  it('automatically reconnects when returning to visible if socket disconnected in background', async () => {
    const client = makeClient();
    await client.start();
    expect(mockState.startImpl).toHaveBeenCalledTimes(1);
    expect(mockState.reconnectDelays?.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(20_000);

    // Simulate OS dropping connection while backgrounded
    fakeDoc.hide();
    mockState.hubState = 0;
    mockState.oncloseCb?.();

    // Returning to foreground should automatically restart signaling
    fakeDoc.show();
    await vi.waitFor(() => expect(mockState.startImpl).toHaveBeenCalledTimes(2));
    await client.dispose();
  });

  it('probes observed session via heartbeat when returning from hidden while connected', async () => {
    const client = makeClient();
    await client.start();
    await client.observe('11111111-1111-4111-8111-111111111111');
    mockState.invokeImpl.mockClear();

    fakeDoc.hide();
    fakeDoc.show();
    await vi.waitFor(() =>
      expect(mockState.invokeImpl).toHaveBeenCalledWith(
        'Heartbeat',
        '11111111-1111-4111-8111-111111111111'
      )
    );
    await client.dispose();
  });

  it('does not auto-reconnect on visibilitychange after intentional stop', async () => {
    const client = makeClient();
    await client.start();
    await client.stop();
    mockState.startImpl.mockClear();

    fakeDoc.hide();
    fakeDoc.show();
    await Promise.resolve();
    expect(mockState.startImpl).not.toHaveBeenCalled();
    await client.dispose();
  });

  it('restarts immediately when returning to visible while reconnecting', async () => {
    const client = makeClient();
    await client.start();
    expect(mockState.startImpl).toHaveBeenCalledTimes(1);

    fakeDoc.hide();
    mockState.hubState = 4; // Reconnecting
    mockState.onreconnectingCb?.();

    fakeDoc.show();
    await vi.waitFor(() => expect(mockState.startImpl).toHaveBeenCalledTimes(2));
    expect(mockState.stopImpl).toHaveBeenCalled();
    await client.dispose();
  });

  it('restarts stale connected socket when visibility heartbeat probe times out', async () => {
    vi.useFakeTimers();
    const client = makeClient();
    await client.start();
    await client.observe('11111111-1111-4111-8111-111111111111');
    mockState.startImpl.mockClear();
    mockState.stopImpl.mockClear();
    mockState.invokeImpl.mockImplementation((method: string) => {
      if (method === 'Heartbeat') return new Promise(() => {});
      return Promise.resolve();
    });

    fakeDoc.hide();
    fakeDoc.show();
    await vi.advanceTimersByTimeAsync(4000);
    await vi.waitFor(() => expect(mockState.startImpl).toHaveBeenCalledTimes(1));
    expect(mockState.stopImpl).toHaveBeenCalled();
    await client.dispose();
    vi.useRealTimers();
  });

  it('parses exact and legacy SignalR HubException error codes cleanly', () => {
    expect(parseHubErrorCode(new Error('SESSION_EXPIRED'))).toBe('SESSION_EXPIRED');
    expect(
      parseHubErrorCode(
        new Error(
          "An unexpected error occurred invoking 'ObserveSession' on the server. HubException: NOT_A_MEMBER"
        )
      )
    ).toBe('NOT_A_MEMBER');
    expect(parseHubErrorCode(new Error('unexpected failure message'))).toBe('SIGNALING_ERROR');
    expect(parseHubErrorCode(new Error('Network ERROR'))).toBe('SIGNALING_ERROR');
    expect(parseHubErrorCode(new Error('Connection closed with CODE'))).toBe('SIGNALING_ERROR');
    expect(parseHubErrorCode('NOT_AN_ERROR')).toBe('SIGNALING_ERROR');
  });

  it('allows SignalR transport fallback instead of hardcoding WebSockets only', async () => {
    const client = makeClient();
    await client.start();
    expect(mockState.withUrlOptions?.transport).toBeUndefined();
    expect(mockState.withUrlOptions?.headers).toEqual({ 'X-CSRF-TOKEN': 'csrf-123' });
    await client.dispose();
  });

  it('ignores CREDENTIAL_ROTATED invalidation while SessionClient is actively renewing', async () => {
    let renewCb: (() => Promise<void>) | undefined;
    const api = {
      csrfToken: 'csrf-123',
      isRenewing: true,
      onRenewed: (cb: () => Promise<void>) => {
        renewCb = cb;
        return () => {};
      },
      onRenewalFailed: () => () => {}
    } as unknown as SessionClient;
    const client = new SignalingClient(api);
    const onInvalidated = vi.fn();
    client.on('CredentialInvalidated', onInvalidated);

    await client.start();
    await client.observe('11111111-1111-4111-8111-111111111111');
    mockState.handlers.get('CredentialInvalidated')?.('CREDENTIAL_ROTATED');

    expect(onInvalidated).not.toHaveBeenCalled();
    expect(Reflect.get(client, 'invalidated')).toBe(false);
    await renewCb?.();
    expect(client.canSignal).toBe(true);
    await client.dispose();
  });

  it('restores CREDENTIAL_ROTATED invalidation if renew fails after server invalidated connection', async () => {
    let failCb: (() => void) | undefined;
    const api = {
      csrfToken: 'csrf-123',
      isRenewing: true,
      onRenewed: () => () => {},
      onRenewalFailed: (cb: () => void) => {
        failCb = cb;
        return () => {};
      }
    } as unknown as SessionClient;
    const client = new SignalingClient(api);
    const onInvalidated = vi.fn();
    client.on('CredentialInvalidated', onInvalidated);

    await client.start();
    mockState.handlers.get('CredentialInvalidated')?.('CREDENTIAL_ROTATED');
    expect(onInvalidated).not.toHaveBeenCalled();

    failCb?.();
    expect(onInvalidated).toHaveBeenCalledWith({ reason: 'CREDENTIAL_ROTATED' });
    expect(Reflect.get(client, 'invalidated')).toBe(true);
    await client.dispose();
  });

  it('schedules reconnect if start() rejects transiently during onRenewed recovery', async () => {
    vi.useFakeTimers();
    let renewCb: (() => Promise<void>) | undefined;
    const api = {
      csrfToken: 'csrf-123',
      isRenewing: false,
      onRenewed: (cb: () => Promise<void>) => {
        renewCb = cb;
        return () => {};
      },
      onRenewalFailed: () => () => {}
    } as unknown as SessionClient;
    const client = new SignalingClient(api);
    await client.start();
    mockState.startImpl.mockRejectedValueOnce(new Error('transient')).mockResolvedValueOnce();

    await expect(renewCb?.()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    await Promise.resolve();
    expect(mockState.startImpl).toHaveBeenCalledTimes(3);
    await client.dispose();
    vi.useRealTimers();
  });
});
