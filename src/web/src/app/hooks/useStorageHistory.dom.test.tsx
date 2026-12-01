import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  discardImpl: vi.fn(async () => {})
}));

vi.mock('../../features/storage/capabilities', () => ({
  detectStorageCapabilities: vi.fn(async () => ({
    secureContext: true,
    opfs: true,
    syncAccessHandle: true,
    indexedDb: true,
    webLocks: true,
    quotaBytes: 1024 * 1024,
    usageBytes: 0,
    persistent: true
  })),
  requireStorageCapabilities: vi.fn()
}));

vi.mock('../../features/storage/opfs-client', () => ({
  OpfsClient: class {
    list = vi.fn(async () => []);
    discard = mockState.discardImpl;
    dispose = vi.fn();
  }
}));

import { useStorageHistory } from './useStorageHistory';

describe('useStorageHistory (DOM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not call onError after unmount when discardRecord rejects', async () => {
    let rejectDiscard!: (err: Error) => void;
    mockState.discardImpl.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDiscard = reject;
        })
    );

    const { result, unmount } = renderHook(() =>
      useStorageHistory({
        sessionId: 'sess-1',
        lastSaved: null
      })
    );

    await waitFor(() => expect(result.current.historyStorage).not.toBeNull());

    const onError = vi.fn();
    let discardPromise!: Promise<void>;
    act(() => {
      discardPromise = result.current.discardRecord('t-1', onError);
    });
    expect(onError).toHaveBeenCalledWith('');
    onError.mockClear();

    unmount();

    await act(async () => {
      rejectDiscard(new Error('STORAGE_INTERRUPTED'));
      await discardPromise;
    });

    expect(onError).not.toHaveBeenCalled();
  });
});
