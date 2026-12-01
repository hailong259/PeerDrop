import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SignalingClient } from '../../features/pairing/signalr-client';
import type { SessionView } from '../../features/pairing/session-types';
import type { TransferRecord } from '../../features/storage/storage-types';
import type { TransferProgress } from '../../features/transfer/protocol-types';
import { I18nProvider } from '../../i18n/I18nContext';
import type { ActiveTransport, PairState } from './usePeerConnection';

const mockControl = vi.hoisted(() => ({
  wakeAcquire: vi.fn(async () => true),
  wakeRelease: vi.fn(),
  wakeDispose: vi.fn(),
  opfsInstances: [] as Array<{
    list: ReturnType<typeof vi.fn>;
    discard: ReturnType<typeof vi.fn>;
    recover: ReturnType<typeof vi.fn>;
    getFile: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }>,
  latestBatchCallbacks: null as {
    onProgress?: (value: TransferProgress) => void;
    onResumeOffer?: (record: TransferRecord) => void;
    onBatchState?: (snapshot: unknown) => void;
    onResumeSaved?: (transferId: string) => void;
  } | null,
  mockBatch: {
    offer: vi.fn(async () => {}),
    accept: vi.fn(async () => {}),
    reject: vi.fn(),
    cancel: vi.fn(async () => {}),
    resumeRecord: vi.fn(async () => true),
    retrySave: vi.fn(),
    resumeQueue: vi.fn(),
    handleAuthorityChange: vi.fn(),
    onPermit: vi.fn(),
    getFile: vi.fn(),
    isPaused: false,
    snapshot: null as unknown,
    currentDirectory: undefined as FileSystemDirectoryHandle | undefined
  },
  mockEngine: {
    waitForProtocol: vi.fn(async () => {}),
    sendText: vi.fn(),
    sendResumeAvailable: vi.fn(),
    onPermit: vi.fn(),
    pause: vi.fn(),
    continueCurrent: vi.fn(),
    cancel: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    reject: vi.fn(),
    currentFile: undefined
  }
}));

vi.mock('../../features/device/wake-lock', () => ({
  WakeLockManager: class {
    acquire = mockControl.wakeAcquire;
    release = mockControl.wakeRelease;
    dispose = mockControl.wakeDispose;
  }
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
    discard = vi.fn(async () => {});
    recover = vi.fn(async () => null);
    getFile = vi.fn(async () => new File(['hi'], 'hi.txt', { type: 'text/plain' }));
    dispose = vi.fn();
    constructor() {
      mockControl.opfsInstances.push(this);
    }
  }
}));

vi.mock('../test-boundary', async importOriginal => {
  const actual = await importOriginal<typeof import('../test-boundary')>();
  return {
    ...actual,
    createApplicationStorageClient: vi.fn(async () => ({
      list: vi.fn(async () => []),
      discard: vi.fn(async () => {}),
      recover: vi.fn(async () => null),
      getFile: vi.fn(async () => new File(['hi'], 'hi.txt', { type: 'text/plain' })),
      dispose: vi.fn()
    }))
  };
});

vi.mock('../../features/transfer/batch-transfer-session', () => ({
  createBatchTransferSession: vi.fn(options => {
    mockControl.latestBatchCallbacks = options;
    return {
      engine: mockControl.mockEngine,
      batch: mockControl.mockBatch,
      dispose: vi.fn()
    };
  })
}));

import { useTransferSession } from './useTransferSession';

function makeSignaling(): SignalingClient {
  return {
    canSignal: true,
    on: vi.fn(() => () => {}),
    authorizeFileOffer: vi.fn(),
    authorizeBatchOffer: vi.fn()
  } as unknown as SignalingClient;
}

function makePair(sessionId: string, state: SessionView['state'] = 'paired'): PairState {
  return {
    actorId: 'owner-1',
    session: {
      sessionId,
      ownerId: 'owner-1',
      guestId: 'guest-1',
      state,
      ownerLabel: 'Owner',
      guestLabel: 'Guest',
      directJoin: false
    }
  };
}

function makeTransport(session: SessionView): ActiveTransport {
  return {
    actorId: 'owner-1',
    epoch: '11111111-1111-4111-8111-111111111111',
    session,
    channel: { readyState: 'open' } as RTCDataChannel
  };
}

const sampleRecord: TransferRecord = {
  schemaVersion: 1,
  manifest: {
    protocolVersion: 2,
    transferId: 't-1',
    name: 'report.txt',
    size: 100,
    mimeType: 'text/plain',
    lastModified: 1,
    fastFingerprint: 'f'.repeat(64),
    integrityBlockSize: 1048576
  },
  checkpoint: { durableOffset: 50, nextBlockIndex: 0 },
  stage: 'paused',
  updatedAt: 1,
  locator: 't-1.partial'
};

describe('useTransferSession behavior (DOM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockControl.opfsInstances.length = 0;
    mockControl.latestBatchCallbacks = null;
    mockControl.mockBatch.currentDirectory = undefined;
    document.body.className = '';
  });

  afterEach(() => {
    document.body.className = '';
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <I18nProvider locale="en">{children}</I18nProvider>
  );

  it('acquires wake lock on active transfer, releases when idle, and disposes on unmount', async () => {
    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
    const maxMessageBytes = () => 65536;
    const pair = makePair('session-1');
    const transport = makeTransport(pair.session);

    const { result, unmount } = renderHook(
      ({ p, t }: { p: PairState | null; t: ActiveTransport | null }) =>
        useTransferSession({
          signaling,
          pair: p,
          transport: t,
          hadTransport: !!t,
          connectionState: 'connected',
          cohortRef,
          currentRouteRef,
          maxMessageBytes
        }),
      { initialProps: { p: pair, t: transport }, wrapper }
    );

    await waitFor(() => expect(result.current.transfer).not.toBeNull());
    expect(mockControl.wakeRelease).toHaveBeenCalled();

    act(() => {
      mockControl.latestBatchCallbacks?.onProgress?.({
        transferId: 't-1',
        bytesQueued: 50,
        bytesReceived: 50,
        durableOffset: 0,
        totalBytes: 100,
        stage: 'transferring',
        bytesPerSecond: 100,
        etaSeconds: 1,
        updatedAt: Date.now()
      });
    });

    await waitFor(() => expect(mockControl.wakeAcquire).toHaveBeenCalled());
    expect(document.body.classList.contains('transferring')).toBe(true);

    act(() => {
      mockControl.latestBatchCallbacks?.onProgress?.({
        transferId: 't-1',
        bytesQueued: 100,
        bytesReceived: 100,
        durableOffset: 100,
        totalBytes: 100,
        stage: 'verified',
        bytesPerSecond: null,
        etaSeconds: null,
        updatedAt: Date.now()
      });
    });

    await waitFor(() => expect(document.body.classList.contains('transferring')).toBe(false));

    unmount();
    expect(mockControl.wakeDispose).toHaveBeenCalledOnce();
  });

  it('handles resume prompts, source mismatch errors, preview, and session reset', async () => {
    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
    const maxMessageBytes = () => 65536;
    const pair1 = makePair('session-1');
    const transport1 = makeTransport(pair1.session);

    const { result, rerender } = renderHook(
      ({ p, t }: { p: PairState | null; t: ActiveTransport | null }) =>
        useTransferSession({
          signaling,
          pair: p,
          transport: t,
          hadTransport: !!t,
          connectionState: 'connected',
          cohortRef,
          currentRouteRef,
          maxMessageBytes
        }),
      {
        initialProps: { p: pair1 as PairState | null, t: transport1 as ActiveTransport | null },
        wrapper
      }
    );

    await waitFor(() => expect(result.current.transfer).not.toBeNull());

    // Simulate incoming resume offer requiring user re-selection
    act(() => {
      mockControl.latestBatchCallbacks?.onResumeOffer?.(sampleRecord);
    });
    expect(result.current.workspaceProps.resumeRequest).toEqual(sampleRecord);

    // Wrong source file sets wrongFileName and SOURCE_MISMATCH
    mockControl.mockEngine.resume.mockRejectedValueOnce(new Error('SOURCE_MISMATCH'));
    const wrongFile = new File(['wrong'], 'other.txt', { type: 'text/plain' });
    await act(async () => {
      await result.current.workspaceProps.onSelectAndResume(wrongFile);
    });
    expect(result.current.workspaceProps.resumeError).toBe('SOURCE_MISMATCH');
    expect(result.current.workspaceProps.wrongFileName).toBe('other.txt');

    // Preview on sent file uses batch.getFile
    const sentFile = new File(['hello'], 'sent.txt', { type: 'text/plain' });
    mockControl.mockBatch.getFile.mockReturnValueOnce(sentFile);
    await act(async () => {
      await result.current.workspaceProps.onPreview?.({
        transferId: 't-1',
        name: 'sent.txt',
        size: 5,
        stage: 'saved'
      });
    });
    expect(result.current.preview).toEqual({
      file: sentFile,
      name: 'sent.txt',
      mimeType: 'text/plain'
    });

    // Switching to unpaired resets resumeRequest and preview
    rerender({
      p: { ...pair1, session: { ...pair1.session, state: 'inviting' } },
      t: null
    });
    expect(result.current.workspaceProps.resumeRequest).toBeNull();
    expect(result.current.preview).toBeNull();
  });

  it('onStartNew resets progress, snapshot, and errors without clearing lastSaved', async () => {
    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
    const maxMessageBytes = () => 65536;
    const pair = makePair('session-1');
    const transport = makeTransport(pair.session);

    const { result } = renderHook(
      () =>
        useTransferSession({
          signaling,
          pair,
          transport,
          hadTransport: true,
          connectionState: 'connected',
          cohortRef,
          currentRouteRef,
          maxMessageBytes
        }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.transfer).not.toBeNull());

    act(() => {
      mockControl.latestBatchCallbacks?.onResumeSaved?.('t-saved-1');
      mockControl.latestBatchCallbacks?.onProgress?.({
        transferId: 't-saved-1',
        bytesQueued: 100,
        bytesReceived: 100,
        durableOffset: 100,
        totalBytes: 100,
        stage: 'verified',
        bytesPerSecond: null,
        etaSeconds: null,
        updatedAt: Date.now()
      });
    });

    await waitFor(() => expect(result.current.displayProgress?.stage).toBe('saved'));

    act(() => {
      result.current.workspaceProps.onStartNew?.();
    });

    expect(result.current.displayProgress).toBeNull();
    expect(result.current.workspaceProps.snapshot).toBeNull();
    expect(result.current.workspaceProps.autoResumedNotice).toBeNull();
    expect(result.current.workspaceProps.resumeError).toBe('');
    expect(result.current.workspaceProps.workspaceError).toBe('');

    // lastSaved remains set, so a verified progress event for that transferId still resolves as saved.
    act(() => {
      mockControl.latestBatchCallbacks?.onProgress?.({
        transferId: 't-saved-1',
        bytesQueued: 100,
        bytesReceived: 100,
        durableOffset: 100,
        totalBytes: 100,
        stage: 'verified',
        bytesPerSecond: null,
        etaSeconds: null,
        updatedAt: Date.now()
      });
    });

    await waitFor(() => expect(result.current.displayProgress).not.toBeNull());
    expect(result.current.displayProgress?.stage).toBe('saved');
  });
});
