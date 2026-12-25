import { StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SignalingClient } from '../../features/pairing/signalr-client';
import type { SessionView } from '../../features/pairing/session-types';
import type { TransferRecord } from '../../features/storage/storage-types';
import type { TransferProgress } from '../../features/transfer/protocol-types';
import { createBatchTransferSession } from '../../features/transfer/batch-transfer-session';
import { I18nProvider } from '../../i18n/I18nContext';
import { createApplicationStorageClient } from '../test-boundary';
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
    onResumeSaveError?: (code: string) => void;
  } | null,
  mockBatch: {
    offer: vi.fn(async () => {}),
    accept: vi.fn(async () => {}),
    reject: vi.fn(),
    cancel: vi.fn(async () => {}),
    canResumeWithoutPicker: vi.fn(async () => true),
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
    busy: vi.fn(() => false),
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

import { useTransferEngine } from './useTransferEngine';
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

  it('resets transfer and error state when transport changes', async () => {
    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
    const maxMessageBytes = () => 65536;
    const pair = makePair('session-1');
    const transport1 = makeTransport(pair.session);
    const transport2: ActiveTransport = {
      ...transport1,
      epoch: '22222222-2222-4222-8222-222222222222',
      channel: { readyState: 'open' } as RTCDataChannel
    };

    const { result, rerender } = renderHook(
      ({ t }: { t: ActiveTransport }) =>
        useTransferSession({
          signaling,
          pair,
          transport: t,
          hadTransport: true,
          connectionState: 'connected',
          cohortRef,
          currentRouteRef,
          maxMessageBytes
        }),
      { initialProps: { t: transport1 }, wrapper }
    );

    await waitFor(() => expect(result.current.transfer).not.toBeNull());
    const initialDispose = vi.mocked(createBatchTransferSession).mock.results[0]?.value.dispose;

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
    await waitFor(() => expect(result.current.progress).not.toBeNull());

    rerender({ t: transport2 });
    expect(result.current.progress).toBeNull();
    expect(result.current.workspaceProps.snapshot).toBeNull();
    expect(initialDispose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(vi.mocked(createBatchTransferSession)).toHaveBeenCalledTimes(2));
  });

  it('resets session-scoped pending files, preview, and resume state when session id changes', async () => {
    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
    const maxMessageBytes = () => 65536;
    const pair1 = makePair('session-1');
    const transport1 = makeTransport(pair1.session);
    const pair2 = makePair('session-2');
    const transport2 = makeTransport(pair2.session);

    const { result, rerender } = renderHook(
      ({ p, t }: { p: PairState; t: ActiveTransport }) =>
        useTransferSession({
          signaling,
          pair: p,
          transport: t,
          hadTransport: true,
          connectionState: 'connected',
          cohortRef,
          currentRouteRef,
          maxMessageBytes
        }),
      { initialProps: { p: pair1, t: transport1 }, wrapper }
    );

    await waitFor(() => expect(result.current.transfer).not.toBeNull());

    const dt = {
      0: new File(['abc'], 'a.txt'),
      length: 1,
      item: () => null
    } as unknown as FileList;
    act(() => {
      result.current.workspaceProps.onFilesSelected(dt);
      mockControl.latestBatchCallbacks?.onResumeOffer?.(sampleRecord);
    });
    expect(result.current.workspaceProps.pendingFiles).toHaveLength(1);
    expect(result.current.workspaceProps.resumeRequest).toEqual(sampleRecord);

    rerender({ p: pair2, t: transport2 });
    expect(result.current.workspaceProps.pendingFiles).toHaveLength(0);
    expect(result.current.workspaceProps.resumeRequest).toBeNull();
    expect(result.current.preview).toBeNull();
  });

  it('auto-resumes the durable partial from the same remote actor via client.recover on transport reconnect', async () => {
    // Durable journal contents: empty until the receive is interrupted.
    const durable: TransferRecord[] = [];
    const interrupted: TransferRecord = { ...sampleRecord, remoteActorId: 'guest-1' };
    const recoverMock = vi.fn(async () => interrupted);
    const listMock = vi.fn(async () => [...durable]);
    vi.mocked(createApplicationStorageClient).mockImplementation(
      async () =>
        ({
          list: listMock,
          get: vi.fn(async (id: string) => durable.find(r => r.manifest.transferId === id) ?? null),
          close: vi.fn(async () => {}),
          discard: vi.fn(async () => {}),
          recover: recoverMock,
          getFile: vi.fn(async () => new File(['hi'], 'hi.txt', { type: 'text/plain' })),
          dispose: vi.fn()
        }) as never
    );

    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
    const maxMessageBytes = () => 65536;
    const pair = makePair('session-1');
    const transport1 = makeTransport(pair.session);
    const transport2: ActiveTransport = {
      ...transport1,
      epoch: '33333333-3333-4333-8333-333333333333'
    };

    const { result, rerender } = renderHook(
      ({ t }: { t: ActiveTransport | null }) =>
        useTransferSession({
          signaling,
          pair,
          transport: t,
          hadTransport: true,
          connectionState: 'connected',
          cohortRef,
          currentRouteRef,
          maxMessageBytes
        }),
      { initialProps: { t: transport1 as ActiveTransport | null }, wrapper }
    );

    await waitFor(() => expect(result.current.transfer).not.toBeNull());

    // Simulate active receive reaching durableOffset > 0 (not yet verified/saved).
    mockControl.mockBatch.snapshot = {
      batchId: 'b-1',
      direction: 'receive',
      stage: 'transferring',
      currentIndex: 0,
      entries: [
        {
          transferId: 't-1',
          name: 'report.txt',
          size: 100,
          stage: 'transferring',
          progress: {
            transferId: 't-1',
            bytesQueued: 50,
            bytesReceived: 50,
            durableOffset: 50,
            totalBytes: 100,
            stage: 'transferring',
            bytesPerSecond: 10,
            etaSeconds: 5,
            updatedAt: Date.now()
          }
        }
      ]
    };
    act(() => {
      mockControl.latestBatchCallbacks?.onBatchState?.(mockControl.mockBatch.snapshot);
    });

    // No partial existed when the first transport started, so nothing was resumed.
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    expect(recoverMock).not.toHaveBeenCalled();

    // The receive is interrupted with 50 bytes journaled, then a new transport opens while paired.
    durable.push(interrupted);
    rerender({ t: null });
    rerender({ t: transport2 });

    await waitFor(() => expect(recoverMock).toHaveBeenCalledWith('t-1'));
    await waitFor(() =>
      expect(mockControl.mockBatch.resumeRecord).toHaveBeenCalledWith(
        interrupted,
        expect.objectContaining({ allowPicker: false })
      )
    );
    await waitFor(() => expect(result.current.workspaceProps.autoResumedNotice).toContain('50%'));
    expect(mockControl.mockEngine.sendResumeAvailable).not.toHaveBeenCalled();
    durable.length = 0;
  });

  it('previews received file from selected directory and falls back to history storage', async () => {
    const historyFile = new File(['from-history'], 'hist.txt', { type: 'text/plain' });

    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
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
          maxMessageBytes: () => 65536
        }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.transfer).not.toBeNull());
    await waitFor(() => expect(mockControl.opfsInstances.length).toBeGreaterThan(0));
    const historyClient = mockControl.opfsInstances[0]!;
    historyClient.getFile.mockResolvedValueOnce(historyFile);

    const dirFile = new File(['from-dir'], 'dir.txt', { type: 'text/plain' });
    act(() => {
      mockControl.latestBatchCallbacks?.onBatchState?.({
        batchId: 'b-rx',
        direction: 'receive',
        stage: 'done',
        currentIndex: 0,
        entries: [{ transferId: 't-dir', name: 'dir.txt', size: 8, stage: 'saved' }]
      });
    });

    mockControl.mockBatch.currentDirectory = {
      name: 'Downloads',
      getFileHandle: vi.fn(async () => ({
        getFile: vi.fn(async () => dirFile)
      }))
    } as unknown as FileSystemDirectoryHandle;

    await act(async () => {
      await result.current.workspaceProps.onPreview?.({
        transferId: 't-dir',
        name: 'dir.txt',
        size: 8,
        stage: 'saved'
      });
    });
    expect(result.current.preview?.file).toBe(dirFile);

    // Without directory handle, preview falls back to history storage.
    mockControl.mockBatch.currentDirectory = undefined;
    await act(async () => {
      await result.current.workspaceProps.onPreview?.({
        transferId: 't-hist',
        name: 'hist.txt',
        size: 12,
        stage: 'saved'
      });
    });
    expect(historyClient.getFile).toHaveBeenCalledWith('t-hist');
    expect(result.current.preview?.file).toBe(historyFile);
  });

  it('initializes and disposes cleanly under React.StrictMode', async () => {
    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
    const pair = makePair('session-1');
    const transport = makeTransport(pair.session);

    const strictWrapper = ({ children }: { children: React.ReactNode }) => (
      <StrictMode>
        <I18nProvider locale="en">{children}</I18nProvider>
      </StrictMode>
    );

    const { result, unmount } = renderHook(
      () =>
        useTransferSession({
          signaling,
          pair,
          transport,
          hadTransport: true,
          connectionState: 'connected',
          cohortRef,
          currentRouteRef,
          maxMessageBytes: () => 65536
        }),
      { wrapper: strictWrapper }
    );

    await waitFor(() => expect(result.current.transfer).not.toBeNull());
    unmount();
    expect(mockControl.wakeDispose).toHaveBeenCalled();
  });

  it('does not recreate transfer session when callback props get new references on rerender', async () => {
    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
    const pair = makePair('session-1');
    const transport = makeTransport(pair.session);

    const firstOnSetResumeError = vi.fn();
    const secondOnSetResumeError = vi.fn();

    const { result, rerender } = renderHook(
      ({ errCb }: { errCb: (code: string) => void }) =>
        useTransferEngine({
          signaling,
          pair,
          transport,
          cohortRef,
          currentRouteRef,
          maxMessageBytes: () => 65536,
          onClearPendingFiles: () => {},
          onSetResumeRequest: () => {},
          onSetRemoteResumeFiles: () => {},
          onSetAutoResumedPercent: () => {},
          onSetResumeError: errCb,
          onSetWrongFileName: () => {},
          onRemoveRemoteResume: () => {}
        }),
      { initialProps: { errCb: firstOnSetResumeError } }
    );

    await waitFor(() => expect(result.current.transfer).not.toBeNull());
    expect(vi.mocked(createBatchTransferSession)).toHaveBeenCalledTimes(1);

    rerender({ errCb: secondOnSetResumeError });
    // Flush effects and verify createBatchTransferSession was NOT re-created.
    await act(async () => {});
    expect(vi.mocked(createBatchTransferSession)).toHaveBeenCalledTimes(1);

    act(() => {
      mockControl.latestBatchCallbacks?.onResumeSaveError?.('RESUME_FAILED');
    });
    expect(firstOnSetResumeError).not.toHaveBeenCalled();
    expect(secondOnSetResumeError).toHaveBeenCalledWith('RESUME_FAILED');
  });

  it('acquires wake lock during paired negotiating/recovering without body.transferring class and forwards onKeepaliveTimeout', async () => {
    const signaling = makeSignaling();
    const cohortRef = { current: 'session-1:owner-1' };
    const currentRouteRef = { current: 'P2P' as const };
    const pair = makePair('session-1');
    const transport = makeTransport(pair.session);
    const onKeepaliveTimeout = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ state }: { state: 'negotiating' | 'connected' | 'recovering' }) =>
        useTransferSession({
          signaling,
          pair,
          transport,
          hadTransport: true,
          connectionState: state,
          cohortRef,
          currentRouteRef,
          maxMessageBytes: () => 65536,
          onKeepaliveTimeout
        }),
      {
        initialProps: { state: 'negotiating' as 'negotiating' | 'connected' | 'recovering' },
        wrapper
      }
    );

    await waitFor(() => expect(mockControl.wakeAcquire).toHaveBeenCalledTimes(1));
    expect(document.body.classList.contains('transferring')).toBe(false);

    rerender({ state: 'connected' });
    await waitFor(() => expect(mockControl.wakeRelease).toHaveBeenCalled());

    rerender({ state: 'recovering' });
    await waitFor(() => expect(mockControl.wakeAcquire).toHaveBeenCalledTimes(2));
    expect(document.body.classList.contains('transferring')).toBe(false);

    (
      mockControl.latestBatchCallbacks as { onKeepaliveTimeout?: () => void } | null
    )?.onKeepaliveTimeout?.();
    expect(onKeepaliveTimeout).toHaveBeenCalledOnce();
    unmount();
  });
});
