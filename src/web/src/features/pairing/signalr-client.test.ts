import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mockState = {
  hubState: 0, // Disconnected
  startImpl: vi.fn(async () => { mockState.hubState = 2; }),
  stopImpl: vi.fn(async () => { mockState.hubState = 0; }),
  invokeImpl: vi.fn(async () => {}),
  handlers: new Map<string, (...args: unknown[]) => void>(),
  oncloseCb: undefined as (() => void) | undefined,
  onreconnectingCb: undefined as (() => void) | undefined,
  onreconnectedCb: undefined as (() => void) | undefined,
  reconnectDelays: undefined as number[] | undefined,
};

vi.mock('@microsoft/signalr', () => {
  const HubConnectionState = { Disconnected: 0, Connecting: 1, Connected: 2, Disconnecting: 3, Reconnecting: 4 };
  class FakeBuilder {
    withUrl() { return this; }
    withAutomaticReconnect(delays?: number[]) {
      mockState.reconnectDelays = delays;
      return this;
    }
    configureLogging() { return this; }
    build() {
      return {
        get state() { return mockState.hubState; },
        on: (name: string, cb: (...args: unknown[]) => void) => { mockState.handlers.set(name, cb); },
        onreconnecting: (cb: () => void) => { mockState.onreconnectingCb = cb; },
        onreconnected: (cb: () => void) => { mockState.onreconnectedCb = cb; },
        onclose: (cb: () => void) => { mockState.oncloseCb = cb; },
        start: mockState.startImpl,
        stop: mockState.stopImpl,
        invoke: mockState.invokeImpl,
      };
    }
  }
  return {
    HubConnectionBuilder: FakeBuilder,
    HttpTransportType: { WebSockets: 1 },
    HubConnectionState,
    LogLevel: { Warning: 3 },
  };
});

import { SignalingClient } from './signalr-client';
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
    mockState.startImpl.mockClear();
    mockState.stopImpl.mockClear();
    mockState.invokeImpl.mockClear();
    mockState.handlers.clear();
    fakeDoc = new FakeDocument();
    originalDocument = Reflect.get(globalThis, 'document');
    Reflect.set(globalThis, 'document', fakeDoc);
  });

  afterEach(() => {
    Reflect.set(globalThis, 'document', originalDocument);
  });

  function makeClient() {
    const api = {
      csrfToken: 'csrf-123',
      onRenewed: () => () => {},
    } as unknown as SessionClient;
    return new SignalingClient(api);
  }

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
    await vi.waitFor(() => expect(mockState.invokeImpl).toHaveBeenCalledWith('Heartbeat', '11111111-1111-4111-8111-111111111111'));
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
});
