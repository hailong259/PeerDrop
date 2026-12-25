import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionClient } from '../../features/pairing/session-client';
import type { SessionView } from '../../features/pairing/session-types';
import type { SignalingClient, SignalingEvents } from '../../features/pairing/signalr-client';

const ctrlMocks = vi.hoisted(() => ({
  instances: [] as Array<{
    options: {
      iceServers: RTCIceServer[];
      allowTurn?: boolean;
      refreshIceServers?: () => Promise<RTCIceServer[]>;
      onState: (state: string, reason?: string) => void;
      onChannel: (channel: RTCDataChannel, epoch: string) => void;
    };
    connectionState: string;
    peerConnection: RTCPeerConnection | null;
    connect: ReturnType<typeof vi.fn>;
    restartIce: ReturnType<typeof vi.fn>;
    probeDirectRouteUpgrade: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }>
}));

vi.mock('../../features/connection/peer-connection', () => ({
  PeerConnectionController: class {
    connectionState = 'idle';
    peerConnection: RTCPeerConnection | null = null;
    connect = vi.fn(async () => {});
    restartIce = vi.fn(async () => {});
    probeDirectRouteUpgrade = vi.fn(async () => {});
    close = vi.fn();
    constructor(
      public options: {
        iceServers: RTCIceServer[];
        allowTurn?: boolean;
        refreshIceServers?: () => Promise<RTCIceServer[]>;
        onState: (s: string, r?: string) => void;
        onChannel: (c: RTCDataChannel, e: string) => void;
      }
    ) {
      ctrlMocks.instances.push(this);
    }
  }
}));

import { usePeerConnection, type PairState } from './usePeerConnection';

function makeApi(hasTurn = false) {
  return {
    connectionConfig: vi.fn(async (allowTurn = false) => ({
      iceServers:
        allowTurn && hasTurn
          ? [
              { urls: ['stun:s.invalid'] },
              { urls: ['turn:t.invalid:3478'], username: 'u', credential: 'c' }
            ]
          : [{ urls: ['stun:s.invalid'] }],
      iceTransportPolicy: 'all' as const
    }))
  } as unknown as SessionClient;
}

function makeSignaling() {
  const listeners = new Map<keyof SignalingEvents, Set<(p: unknown) => void>>();
  return {
    canSignal: true,
    on: vi.fn(<K extends keyof SignalingEvents>(k: K, cb: (p: SignalingEvents[K]) => void) => {
      const set = listeners.get(k) ?? new Set();
      set.add(cb as (p: unknown) => void);
      listeners.set(k, set);
      return () => set.delete(cb as (p: unknown) => void);
    }),
    observe: vi.fn(async () => {}),
    beginAttempt: vi.fn(),
    relaySdp: vi.fn(),
    relayIce: vi.fn()
  } as unknown as SignalingClient;
}

const session: SessionView = {
  sessionId: 'sess-1',
  ownerId: 'owner-1',
  guestId: 'guest-1',
  state: 'paired'
};

describe('usePeerConnection resilience & route selection (DOM)', () => {
  beforeEach(() => {
    ctrlMocks.instances.length = 0;
    vi.stubGlobal('RTCPeerConnection', class {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('probes active channel on SessionChanged reconnect and restarts when zombie probe fails', async () => {
    const api = makeApi();
    const signaling = makeSignaling();
    const probeChannel = vi.fn(async () => false);
    const pairState: { current: PairState | null } = { current: { session, actorId: 'owner-1' } };

    const { result, rerender, unmount } = renderHook(
      ({ pair }: { pair: PairState | null }) =>
        usePeerConnection({
          api,
          signaling,
          pair,
          canOffer: true,
          onPairChange: next => {
            pairState.current = next;
          },
          probeChannel
        }),
      { initialProps: { pair: pairState.current } }
    );

    act(() => {
      result.current.sessionChanged(session, 'owner-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));

    const first = ctrlMocks.instances[0]!;
    const channel = { readyState: 'open', close: vi.fn() } as unknown as RTCDataChannel;
    act(() => {
      first.connectionState = 'connected';
      first.options.onState('connected');
      first.options.onChannel(channel, 'epoch-1');
    });
    rerender({ pair: pairState.current });

    act(() => {
      result.current.sessionChanged(session, 'owner-1', true);
    });

    await waitFor(() => expect(probeChannel).toHaveBeenCalledOnce());
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(2));
    unmount();
  });

  it('keeps active channel on SessionChanged reconnect when zombie probe succeeds', async () => {
    const api = makeApi();
    const signaling = makeSignaling();
    const probeChannel = vi.fn(async () => true);

    const { result, unmount } = renderHook(() =>
      usePeerConnection({
        api,
        signaling,
        pair: { session, actorId: 'owner-1' },
        canOffer: true,
        onPairChange: () => {},
        probeChannel
      })
    );

    act(() => {
      result.current.sessionChanged(session, 'owner-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));

    const first = ctrlMocks.instances[0]!;
    const channel = { readyState: 'open', close: vi.fn() } as unknown as RTCDataChannel;
    act(() => {
      first.connectionState = 'connected';
      first.options.onState('connected');
      first.options.onChannel(channel, 'epoch-1');
    });

    act(() => {
      result.current.sessionChanged(session, 'owner-1', true);
    });

    await waitFor(() => expect(probeChannel).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(ctrlMocks.instances).toHaveLength(1);
    unmount();
  });

  it('handleKeepaliveTimeout restarts ICE for owner and closes + observes for guest', async () => {
    const api = makeApi();
    const signaling = makeSignaling();

    const ownerHook = renderHook(() =>
      usePeerConnection({
        api,
        signaling,
        pair: { session, actorId: 'owner-1' },
        canOffer: true,
        onPairChange: () => {}
      })
    );
    act(() => {
      ownerHook.result.current.sessionChanged(session, 'owner-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));
    const ownerCtrl = ctrlMocks.instances[0]!;
    ownerCtrl.connectionState = 'connected';
    await act(async () => {
      ownerHook.result.current.handleKeepaliveTimeout();
    });
    expect(ownerCtrl.restartIce).toHaveBeenCalledOnce();
    ownerHook.unmount();

    ctrlMocks.instances.length = 0;
    const guestHook = renderHook(() =>
      usePeerConnection({
        api,
        signaling,
        pair: { session, actorId: 'guest-1' },
        canOffer: true,
        onPairChange: () => {}
      })
    );
    act(() => {
      guestHook.result.current.sessionChanged(session, 'guest-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));
    const guestCtrl = ctrlMocks.instances[0]!;
    const guestChannel = { readyState: 'open', close: vi.fn() } as unknown as RTCDataChannel;
    act(() => {
      guestCtrl.connectionState = 'connected';
      guestCtrl.options.onState('connected');
      guestCtrl.options.onChannel(guestChannel, 'epoch-1');
    });
    await act(async () => {
      guestHook.result.current.handleKeepaliveTimeout();
    });
    expect(guestCtrl.restartIce).not.toHaveBeenCalled();
    expect(guestChannel.close).toHaveBeenCalledOnce();
    expect(signaling.observe).toHaveBeenCalledWith('sess-1');
    guestHook.unmount();
  });

  it('calls connectionConfig(false) initially and never fetches TURN credentials when direct succeeds', async () => {
    const api = makeApi(true);
    const signaling = makeSignaling();

    const { result, unmount } = renderHook(() =>
      usePeerConnection({
        api,
        signaling,
        pair: { session, actorId: 'owner-1' },
        canOffer: true,
        onPairChange: () => {}
      })
    );

    act(() => {
      result.current.sessionChanged(session, 'owner-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));

    expect(api.connectionConfig).toHaveBeenCalledTimes(1);
    expect(api.connectionConfig).toHaveBeenCalledWith(false);
    expect(ctrlMocks.instances[0]!.options.iceServers).toEqual([{ urls: ['stun:s.invalid'] }]);
    expect(result.current.turnConfigured).toBe(false);

    const refreshed = await act(async () => ctrlMocks.instances[0]!.options.refreshIceServers?.());
    expect(api.connectionConfig).toHaveBeenCalledWith(true);
    expect(refreshed).toEqual([
      { urls: ['stun:s.invalid'] },
      { urls: ['turn:t.invalid:3478'], username: 'u', credential: 'c' }
    ]);
    await waitFor(() => expect(result.current.turnConfigured).toBe(true));
    unmount();
  });

  it('skips probeDirectRouteUpgrade while transferring and probes when idle after network recovery', async () => {
    const api = makeApi(true);
    const signaling = makeSignaling();
    const transferring = { current: true };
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

    const { result, unmount } = renderHook(() =>
      usePeerConnection({
        api,
        signaling,
        pair: { session, actorId: 'owner-1' },
        canOffer: true,
        onPairChange: () => {},
        isTransferring: () => transferring.current
      })
    );

    act(() => {
      result.current.sessionChanged(session, 'owner-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));

    const ctrl = ctrlMocks.instances[0]!;
    ctrl.peerConnection = {
      getStats: vi.fn(async () => turnStats)
    } as unknown as RTCPeerConnection;
    const channel = { readyState: 'open', close: vi.fn() } as unknown as RTCDataChannel;
    act(() => {
      ctrl.connectionState = 'connected';
      ctrl.options.onState('connected');
      ctrl.options.onChannel(channel, 'epoch-1');
    });

    await waitFor(() => expect(result.current.routeType).toBe('TURN'));
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await act(async () => {});
    expect(ctrl.probeDirectRouteUpgrade).not.toHaveBeenCalled();

    transferring.current = false;
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(ctrl.probeDirectRouteUpgrade).toHaveBeenCalledOnce());
    unmount();
  });

  it('does not teardown negotiating PC on duplicate SessionChanged or guest channel on owner reconnect', async () => {
    const api = makeApi();
    const signaling = makeSignaling();
    const probeChannel = vi.fn(async () => false);

    // Owner during initial 'negotiating': duplicate SessionChanged echo must NOT recreate PC
    const ownerHook = renderHook(() =>
      usePeerConnection({
        api,
        signaling,
        pair: { session, actorId: 'owner-1' },
        canOffer: true,
        onPairChange: () => {},
        probeChannel
      })
    );
    act(() => {
      ownerHook.result.current.sessionChanged(session, 'owner-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));
    act(() => {
      ctrlMocks.instances[0]!.connectionState = 'negotiating';
      ctrlMocks.instances[0]!.options.onState('negotiating');
    });
    act(() => {
      ownerHook.result.current.sessionChanged(session, 'owner-1', true);
    });
    await act(async () => {});
    expect(ctrlMocks.instances).toHaveLength(1);
    ownerHook.unmount();

    // Guest already connected: Owner reload SessionChanged must NOT teardown Guest channel
    ctrlMocks.instances.length = 0;
    const guestHook = renderHook(() =>
      usePeerConnection({
        api,
        signaling,
        pair: { session, actorId: 'guest-1' },
        canOffer: true,
        onPairChange: () => {},
        probeChannel
      })
    );
    act(() => {
      guestHook.result.current.sessionChanged(session, 'guest-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));
    const guestCtrl = ctrlMocks.instances[0]!;
    const guestChannel = { readyState: 'open', close: vi.fn() } as unknown as RTCDataChannel;
    act(() => {
      guestCtrl.connectionState = 'connected';
      guestCtrl.options.onState('connected');
      guestCtrl.options.onChannel(guestChannel, 'epoch-1');
    });
    act(() => {
      guestHook.result.current.sessionChanged(session, 'guest-1', true);
    });
    await act(async () => {});
    expect(probeChannel).not.toHaveBeenCalled();
    expect(ctrlMocks.instances).toHaveLength(1);
    guestHook.unmount();
  });
});

/**
 * Bug condition exploration (bugfix spec `android-wifi-transfer-reliability`, task 2.4).
 *
 * Defect 1.3 / Requirement 2.3: when the pairing session view becomes `null` mid-transfer without
 * an explicit user close (for example a heartbeat `SESSION_EXPIRED`), `sessionChanged(null)` calls
 * `closeConnection(true)`. In the app `onBeforeClose` is `useTransferEngine.clearBeforePeerClose`,
 * which calls `transfer.cancel(true)` when `cancelActive` is true, so the transfer ends `cancelled`
 * and leaves the auto-resume candidates. The fixed hook treats this as an interruption and must not
 * cancel. The first test encodes the expected behavior and FAILS on the unfixed code. The second
 * documents the preserved explicit-close path (Requirement 3.4) and passes on both.
 */
describe('usePeerConnection session view loss (bug condition exploration)', () => {
  beforeEach(() => {
    ctrlMocks.instances.length = 0;
    vi.stubGlobal('RTCPeerConnection', class {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  /** Mirrors `useTransferEngine.clearBeforePeerClose`: cancel only when `cancelActive` is true. */
  function appWiring() {
    const transfer = { cancel: vi.fn(async (_keepPartial: boolean) => {}) };
    const onBeforeClose = vi.fn((cancelActive: boolean) => {
      if (cancelActive) void transfer.cancel(true).catch(() => {});
    });
    return { transfer, onBeforeClose };
  }

  async function renderWithActiveTransfer() {
    const { transfer, onBeforeClose } = appWiring();
    const hook = renderHook(() =>
      usePeerConnection({
        api: makeApi(),
        signaling: makeSignaling(),
        pair: { session, actorId: 'guest-1' },
        canOffer: true,
        onPairChange: () => {},
        onBeforeClose,
        isTransferring: () => true
      })
    );
    act(() => {
      hook.result.current.sessionChanged(session, 'guest-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));
    const ctrl = ctrlMocks.instances[0]!;
    const channel = { readyState: 'open', close: vi.fn() } as unknown as RTCDataChannel;
    act(() => {
      ctrl.connectionState = 'connected';
      ctrl.options.onState('connected');
      ctrl.options.onChannel(channel, 'epoch-1');
    });
    await waitFor(() => expect(hook.result.current.transport).not.toBeNull());
    onBeforeClose.mockClear();
    transfer.cancel.mockClear();
    return { hook, transfer, onBeforeClose };
  }

  it('does not cancel the active transfer when the session view becomes null', async () => {
    const { hook, transfer, onBeforeClose } = await renderWithActiveTransfer();

    act(() => {
      hook.result.current.sessionChanged(null, 'guest-1');
    });

    expect(onBeforeClose).not.toHaveBeenCalledWith(true);
    expect(transfer.cancel).not.toHaveBeenCalledWith(true);
    hook.unmount();
  });

  it('still cancels the active transfer on an explicit user close', async () => {
    const { hook, transfer, onBeforeClose } = await renderWithActiveTransfer();

    act(() => {
      hook.result.current.closeConnection(true);
    });

    expect(onBeforeClose).toHaveBeenCalledWith(true);
    expect(transfer.cancel).toHaveBeenCalledWith(true);
    hook.unmount();
  });
});

/**
 * Bug condition exploration (bugfix spec `android-wifi-transfer-reliability`, task 2.5).
 *
 * Defect 1.5 / Requirement 2.5: when the peer connection reaches `failed` while a file transfer is
 * interrupted, the retry effect still waited a fixed 8 s before the first automatic reconnect. The
 * fixed hook takes a `hasInterruptedTransfer` option and retries within 1 s. The test observes the
 * guest's retry side effect (`signaling.observe`) and FAILED on the unfixed code. The other tests
 * check that the default jittered schedule (first retry ~1.2 s, from main's reconnect backoff,
 * superseding the original 8 s baseline of Requirement 3.7) applies when nothing is interrupted.
 */
describe('usePeerConnection reconnect backoff (bug condition exploration)', () => {
  beforeEach(() => {
    ctrlMocks.instances.length = 0;
    vi.stubGlobal('RTCPeerConnection', class {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  /** Connects, fails the peer connection, and returns the elapsed ms of the first retry. */
  async function measureFirstRetryMs(hasInterruptedTransfer?: () => boolean) {
    const signaling = makeSignaling();
    const hook = renderHook(() =>
      usePeerConnection({
        api: makeApi(),
        signaling,
        pair: { session, actorId: 'guest-1' },
        canOffer: true,
        onPairChange: () => {},
        isTransferring: () => false,
        ...(hasInterruptedTransfer ? { hasInterruptedTransfer } : {})
      })
    );
    act(() => {
      hook.result.current.sessionChanged(session, 'guest-1', false);
    });
    await waitFor(() => expect(ctrlMocks.instances).toHaveLength(1));
    const ctrl = ctrlMocks.instances[0]!;
    const channel = { readyState: 'open', close: vi.fn() } as unknown as RTCDataChannel;
    act(() => {
      ctrl.connectionState = 'connected';
      ctrl.options.onState('connected');
      ctrl.options.onChannel(channel, 'epoch-1');
    });
    await waitFor(() => expect(hook.result.current.hadTransport).toBe(true));
    vi.mocked(signaling.observe).mockClear();

    vi.useFakeTimers();
    act(() => {
      ctrl.connectionState = 'failed';
      ctrl.options.onState('failed', 'ICE_FAILED');
    });
    expect(hook.result.current.connection.state).toBe('failed');

    const stepMs = 250;
    let firstRetryMs: number | null = null;
    for (let elapsed = stepMs; elapsed <= 10_000; elapsed += stepMs) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(stepMs);
      });
      if (vi.mocked(signaling.observe).mock.calls.length > 0) {
        firstRetryMs = elapsed;
        break;
      }
    }
    hook.unmount();
    return firstRetryMs;
  }

  it.each([
    ['option omitted', undefined],
    ['option false', () => false]
  ])(
    'uses the ~1.2 s jittered first reconnect when nothing is interrupted (%s)',
    async (_label, option) => {
      const firstRetryMs = await measureFirstRetryMs(option);
      // 1200 ms ±20% lands in [960, 1440] ms; the 250 ms polling step observes it at 1000-1500 ms.
      expect(firstRetryMs).not.toBeNull();
      expect(firstRetryMs!).toBeGreaterThanOrEqual(1000);
      expect(firstRetryMs!).toBeLessThanOrEqual(1500);
    }
  );

  it('makes the first automatic reconnect within 1 s while a transfer is interrupted', async () => {
    const firstRetryMs = await measureFirstRetryMs(() => true);

    expect(firstRetryMs, 'no automatic reconnect within 10 s of entering failed').not.toBeNull();
    expect(firstRetryMs!, `first reconnect attempt after ${firstRetryMs} ms`).toBeLessThanOrEqual(
      1000
    );
  });
});
