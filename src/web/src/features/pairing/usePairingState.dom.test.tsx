import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialPairingState, pairingReducer } from './pairing-reducer';
import { sessionStoreKey } from './pairing-storage';
import type { SessionClient } from './session-client';
import type { SessionView } from './session-types';
import type { SignalingClient, SignalingEvents } from './signalr-client';
import { usePairingState } from './usePairingState';

function makeHarness(options: { expiresAt?: string; currentSession?: SessionView | null } = {}) {
  const listeners = new Map<keyof SignalingEvents, Set<(payload: unknown) => void>>();
  let observed = '';
  const api = {
    bootstrap: vi.fn(async () => ({
      actorId: 'actor-1',
      expiresAt: options.expiresAt ?? new Date(Date.now() + 3_600_000).toISOString(),
      csrfToken: 'csrf-1'
    })),
    getCurrentSession: vi.fn(async () => options.currentSession ?? null),
    renew: vi.fn(async () => ({
      actorId: 'actor-1',
      expiresAt: new Date(Date.now() + 7_200_000).toISOString(),
      csrfToken: 'csrf-2'
    }))
  };
  const signaling = {
    canSignal: true,
    get observedSessionId() {
      return observed;
    },
    on: vi.fn(<K extends keyof SignalingEvents>(event: K, fn: (p: SignalingEvents[K]) => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(fn as (p: unknown) => void);
      listeners.set(event, set);
      return () => set.delete(fn as (p: unknown) => void);
    }),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    observe: vi.fn(async (sid: string) => {
      observed = sid;
    }),
    heartbeat: vi.fn(async () => {}),
    probeHeartbeat: vi.fn(async () => {}),
    resetControl: vi.fn(async () => {})
  };
  const emit = <K extends keyof SignalingEvents>(event: K, payload: SignalingEvents[K]) => {
    for (const fn of listeners.get(event) ?? []) fn(payload);
  };
  return { api, signaling, emit };
}

describe('pairingReducer and usePairingState resilience', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('clears transient signaling errors when CONNECTION_STATE connected arrives', () => {
    const base = createInitialPairingState(null);
    for (const code of [
      'NETWORK_ERROR',
      'SIGNALING_UNAVAILABLE',
      'SIGNALING_ERROR',
      'REQUEST_FAILED',
      'HEARTBEAT_TIMEOUT',
      'CREDENTIAL_ROTATED'
    ]) {
      const withErr = pairingReducer(base, { type: 'SET_ERROR', error: code });
      const recovered = pairingReducer(withErr, { type: 'CONNECTION_STATE', state: 'connected' });
      expect(recovered.ready).toBe(true);
      expect(recovered.error).toBe('');
    }
  });

  it('requires re-pair when sessionStorage is empty after browser reopen, and restores when savedSessionId exists', async () => {
    const pairedSession: SessionView = {
      sessionId: 'sess-cookie',
      ownerId: 'actor-1',
      guestId: 'actor-2',
      state: 'paired'
    };

    const reopenHarness = makeHarness({ currentSession: pairedSession });
    const reopenHook = renderHook(() =>
      usePairingState({
        api: reopenHarness.api as unknown as SessionClient,
        signaling: reopenHarness.signaling as unknown as SignalingClient,
        defaultDeviceLabel: 'My Device',
        label: 'My Device'
      })
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(reopenHarness.api.getCurrentSession).not.toHaveBeenCalled();
    expect(reopenHook.result.current.state.phase).not.toBe('paired');
    reopenHook.unmount();

    sessionStorage.setItem(sessionStoreKey, 'sess-cookie');
    const reloadHarness = makeHarness({ currentSession: pairedSession });
    const onSessionChange = vi.fn();
    const reloadHook = renderHook(() =>
      usePairingState({
        api: reloadHarness.api as unknown as SessionClient,
        signaling: reloadHarness.signaling as unknown as SignalingClient,
        defaultDeviceLabel: 'My Device',
        label: 'My Device',
        onSessionChange
      })
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(reloadHarness.api.getCurrentSession).toHaveBeenCalledWith('sess-cookie');
    expect(reloadHook.result.current.state.phase).toBe('paired');
    expect(reloadHook.result.current.state.session?.sessionId).toBe('sess-cookie');
    expect(reloadHarness.signaling.observe).toHaveBeenCalledWith('sess-cookie');
    reloadHook.unmount();
  });

  it('does not mark ready=false on transient heartbeat failure, and reacts to SESSION_EXPIRED', async () => {
    vi.useFakeTimers();
    const pairedSession: SessionView = {
      sessionId: 'sess-hb',
      ownerId: 'actor-1',
      guestId: 'actor-2',
      state: 'paired'
    };
    sessionStorage.setItem(sessionStoreKey, 'sess-hb');
    const h = makeHarness({ currentSession: pairedSession });
    const { ApiError } = await import('./session-client');
    h.signaling.heartbeat.mockRejectedValueOnce(new ApiError('SIGNALING_UNAVAILABLE', 0));

    const { result, unmount } = renderHook(() =>
      usePairingState({
        api: h.api as unknown as SessionClient,
        signaling: h.signaling as unknown as SignalingClient,
        defaultDeviceLabel: 'My Device',
        label: 'My Device'
      })
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.state.ready).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(result.current.state.ready).toBe(true);
    expect(result.current.state.error).toBe('');
    expect(h.signaling.probeHeartbeat).toHaveBeenCalledWith('sess-hb');

    h.signaling.heartbeat.mockRejectedValueOnce(new ApiError('SESSION_EXPIRED', 0));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(result.current.state.ready).toBe(false);
    expect(result.current.state.error).toBe('SESSION_EXPIRED');
    unmount();
  });

  it('schedules proactive api.renew() before expiresAt and skips immediate renew for past expiresAt', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));

    const past = makeHarness({ expiresAt: '2026-11-18T00:00:00Z' });
    const pastHook = renderHook(() =>
      usePairingState({
        api: past.api as unknown as SessionClient,
        signaling: past.signaling as unknown as SignalingClient,
        defaultDeviceLabel: 'My Device',
        label: 'My Device'
      })
    );
    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(past.api.renew).not.toHaveBeenCalled();
    pastHook.unmount();

    const future = makeHarness({ expiresAt: new Date(Date.now() + 1_000_000).toISOString() });
    const futureHook = renderHook(() =>
      usePairingState({
        api: future.api as unknown as SessionClient,
        signaling: future.signaling as unknown as SignalingClient,
        defaultDeviceLabel: 'My Device',
        label: 'My Device'
      })
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(749_999);
    });
    expect(future.api.renew).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(future.api.renew).toHaveBeenCalledOnce();
    futureHook.unmount();
  });

  it('retries proactive renew after 60s on transient error instead of stopping future renewals', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));

    const h = makeHarness({ expiresAt: new Date(Date.now() + 1_000_000).toISOString() });
    const { ApiError } = await import('./session-client');
    h.api.renew.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0)).mockResolvedValueOnce({
      actorId: 'actor-1',
      csrfToken: 'csrf-3',
      expiresAt: new Date(Date.now() + 2_000_000).toISOString()
    });

    const { unmount } = renderHook(() =>
      usePairingState({
        api: h.api as unknown as SessionClient,
        signaling: h.signaling as unknown as SignalingClient,
        defaultDeviceLabel: 'My Device',
        label: 'My Device'
      })
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(750_000);
    });
    expect(h.api.renew).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(h.api.renew).toHaveBeenCalledTimes(2);
    unmount();
  });
});
