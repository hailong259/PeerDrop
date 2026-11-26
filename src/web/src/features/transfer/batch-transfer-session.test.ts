import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createBatchTransferSession } from './batch-transfer-session';
import { batchKvStore } from '../storage/batch-kv';
import { releaseExportLeases } from '../storage/export';
import type { StoragePort, TransferRecord } from '../storage/storage-types';
import type { BatchOfferPermit, TransferPermit } from '../pairing/session-types';
import type { BatchSnapshot } from './batch-types';
import type { ResumeAvailableEntry } from './protocol-types';

class MockChannel extends EventTarget {
  peer?: MockChannel;
  readyState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 524288;
  binaryType = 'arraybuffer';
  send(data: string | ArrayBuffer) {
    if (this.readyState !== 'open') throw new Error('closed');
    const delivered = typeof data === 'string' ? data : data.slice(0);
    queueMicrotask(() =>
      this.peer?.dispatchEvent(new MessageEvent('message', { data: delivered }))
    );
  }
  close() {
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
}

function createMockStorage() {
  const records = new Map<string, TransferRecord>();
  const api: StoragePort = {
    create: async manifest => {
      const rec: TransferRecord = {
        schemaVersion: 1,
        manifest,
        checkpoint: { durableOffset: 0, nextBlockIndex: 0 },
        stage: 'transferring',
        updatedAt: 0,
        locator: `${manifest.transferId}.partial`
      };
      records.set(manifest.transferId, rec);
      return rec;
    },
    commitBlock: async () => ({ durableOffset: 0, nextBlockIndex: 0 }),
    verify: async () => true,
    get: async id => records.get(id) ?? null,
    getFile: async id => {
      const rec = records.get(id);
      return new File([new Uint8Array(rec?.manifest.size ?? 3)], rec?.manifest.name ?? 'file.bin');
    },
    setStage: async (id, stage) => {
      const rec = records.get(id)!;
      const updated = { ...rec, stage };
      records.set(id, updated);
      return updated;
    },
    markSaved: async (id, savedFileName) => {
      const rec = records.get(id)!;
      const updated = { ...rec, stage: 'saved' as const, savedFileName };
      records.set(id, updated);
      return updated;
    },
    recover: async id => records.get(id)!,
    list: async () => Array.from(records.values()),
    close: async () => {},
    discard: async id => {
      records.delete(id);
    }
  };
  return { api, records };
}

function pairSessions(
  opts: {
    canChooseDirectory?: () => boolean;
    onBatchState?: (s: BatchSnapshot) => void;
    onResumeAvailable?: (files: ResumeAvailableEntry[]) => void;
    onContinueInterrupted?: (id: string) => void;
    onResumeSaved?: (id: string) => void;
  } = {}
) {
  const epoch = randomUUID(),
    sessionId = randomUUID(),
    owner = randomUUID(),
    guest = randomUUID();
  const chA = new MockChannel(),
    chB = new MockChannel();
  chA.peer = chB;
  chB.peer = chA;
  const senderStorage = createMockStorage(),
    receiverStorage = createMockStorage();
  const dir = {
    kind: 'directory',
    name: 'Target',
    getFileHandle: async (name: string) => ({
      name,
      createWritable: async () => ({
        write: async () => {},
        close: async () => {},
        abort: async () => {}
      })
    })
  } as unknown as FileSystemDirectoryHandle;

  let senderSession!: ReturnType<typeof createBatchTransferSession>;
  let receiverSession!: ReturnType<typeof createBatchTransferSession>;

  senderSession = createBatchTransferSession({
    channel: chA as unknown as RTCDataChannel,
    epoch,
    identity: { sessionId, localActorId: owner, remoteActorId: guest, role: 'owner' },
    storage: senderStorage.api,
    maxMessageBytes: 16384,
    canChooseDirectory: () => true,
    chooseDirectory: async () => dir,
    canAuthorize: () => true,
    authorizeFile: async transferId => {
      const p: TransferPermit = {
        permitId: randomUUID(),
        sessionId,
        senderId: owner,
        receiverId: guest,
        transferId,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      receiverSession.engine.onPermit(p);
      return p;
    },
    authorizeBatch: async batchId => {
      const p: BatchOfferPermit = {
        permitId: randomUUID(),
        batchId,
        sessionId,
        senderId: owner,
        receiverId: guest,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      receiverSession.batch.onPermit(p);
      return p;
    }
  });

  receiverSession = createBatchTransferSession({
    channel: chB as unknown as RTCDataChannel,
    epoch,
    identity: { sessionId, localActorId: guest, remoteActorId: owner, role: 'guest' },
    storage: receiverStorage.api,
    maxMessageBytes: 16384,
    canChooseDirectory: opts.canChooseDirectory ?? (() => true),
    chooseDirectory: async () => dir,
    canAuthorize: () => true,
    authorizeFile: async transferId => {
      const p: TransferPermit = {
        permitId: randomUUID(),
        sessionId,
        senderId: guest,
        receiverId: owner,
        transferId,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      senderSession.engine.onPermit(p);
      return p;
    },
    authorizeBatch: async batchId => {
      const p: BatchOfferPermit = {
        permitId: randomUUID(),
        batchId,
        sessionId,
        senderId: guest,
        receiverId: owner,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      senderSession.batch.onPermit(p);
      return p;
    },
    onBatchState: opts.onBatchState,
    onResumeAvailable: opts.onResumeAvailable,
    onContinueInterrupted: opts.onContinueInterrupted,
    onResumeSaved: opts.onResumeSaved
  });

  return {
    epoch,
    sessionId,
    owner,
    guest,
    senderSession,
    receiverSession,
    senderStorage,
    receiverStorage
  };
}

describe('batch-transfer-session', () => {
  beforeEach(() => {
    vi.stubGlobal('document', {
      body: { append: vi.fn() },
      createElement: () => ({ href: '', download: '', click: vi.fn(), remove: vi.fn() })
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-download');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(async () => {
    releaseExportLeases();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const s of await batchKvStore.listActiveSessions()) {
      await batchKvStore.removeBatchSession(s.batchId);
    }
  });

  it('persists_batch_session_on_transferring_including_BATCH_RESUME_at_nonzero_index_and_removes_on_terminal', async () => {
    const p = pairSessions();
    const saveSpy = vi.spyOn(batchKvStore, 'saveBatchSession');
    const removeSpy = vi.spyOn(batchKvStore, 'removeBatchSession');

    const files = [
      new File([new Uint8Array([1, 2, 3])], 'f1.bin'),
      new File([new Uint8Array([4, 5, 6])], 'f2.bin')
    ];
    await p.senderSession.batch.offer(files);
    const { batchId } = p.senderSession.batch.snapshot!;
    await vi.waitFor(() =>
      expect(p.receiverSession.batch.snapshot?.stage).toBe('awaiting-consent')
    );

    // Sender resumes via BATCH_RESUME directly at index 1 (currentIndex > 0)
    p.senderSession.batch.onControl({
      type: 'BATCH_RESUME',
      epoch: p.epoch,
      batchId,
      completedIndices: [0],
      nextIndex: 1
    });
    await vi.waitFor(() =>
      expect(saveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          batchId,
          role: 'sender',
          completedIndices: [0]
        })
      )
    );

    await p.senderSession.batch.cancel(true);
    await vi.waitFor(() => expect(removeSpy).toHaveBeenCalledWith(batchId));
    expect(await batchKvStore.getBatchSession(batchId)).toBeNull();

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });

  it('serializes_markFileCompleted_behind_saveBatchSession_and_exports_mobile_download_started', async () => {
    const events: string[] = [];
    let resolveFirstSave!: () => void;
    let firstSaveHeld = false;
    const origSave = batchKvStore.saveBatchSession.bind(batchKvStore);
    const origMark = batchKvStore.markFileCompleted.bind(batchKvStore);
    vi.spyOn(batchKvStore, 'saveBatchSession').mockImplementation(async session => {
      if (!firstSaveHeld) {
        firstSaveHeld = true;
        events.push('save:start');
        await new Promise<void>(resolve => {
          resolveFirstSave = resolve;
        });
        await origSave(session);
        events.push('save:end');
      } else {
        events.push('save:update');
        await origSave(session);
      }
    });
    vi.spyOn(batchKvStore, 'markFileCompleted').mockImplementation(async (batchId, idx) => {
      events.push(`mark:${idx}`);
      await origMark(batchId, idx);
    });
    vi.spyOn(batchKvStore, 'removeBatchSession').mockImplementation(async () => {
      events.push('remove');
    });

    const p = pairSessions({ canChooseDirectory: () => false });
    await p.receiverSession.engine.waitForProtocol();

    const batchId = randomUUID(),
      permitId = randomUUID(),
      id1 = randomUUID(),
      id2 = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId,
      batchId,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId,
      permitId,
      entries: [
        { transferId: id1, name: 'mobile1.bin', size: 3 },
        { transferId: id2, name: 'mobile2.bin', size: 3 }
      ]
    });
    await p.receiverSession.batch.accept();

    // Seed verified record in receiver storage for file 0
    await p.receiverStorage.api.create({
      protocolVersion: 2,
      transferId: id1,
      size: 3,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'mobile1.bin',
      mimeType: '',
      lastModified: 1
    });
    await p.receiverStorage.api.setStage(id1, 'verified');
    p.receiverStorage.records.get(id1)!.checkpoint = { durableOffset: 3, nextBlockIndex: 1 };

    // Trigger saveCurrent while saveBatchSession is still pending
    p.receiverSession.batch.onFileProgress({
      transferId: id1,
      stage: 'verified',
      bytesQueued: 3,
      bytesReceived: 3,
      durableOffset: 3,
      totalBytes: 3,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    await vi.waitFor(() => expect(p.receiverSession.batch.snapshot?.currentIndex).toBe(1));
    // markFileCompleted must wait until saveBatchSession finishes
    expect(events).toEqual(['save:start']);

    resolveFirstSave();
    await vi.waitFor(() =>
      expect(events).toEqual(['save:start', 'save:end', 'mark:0', 'save:update'])
    );
    expect((await batchKvStore.getBatchSession(batchId))?.completedIndices).toEqual([0]);
    expect(p.receiverStorage.records.get(id1)?.stage).toBe('export-pending');

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });

  it('standalone_resume_save_does_not_corrupt_earlier_finished_batch', async () => {
    const markSpy = vi.spyOn(batchKvStore, 'markFileCompleted');
    const onResumeSaved = vi.fn();
    const p = pairSessions({ canChooseDirectory: () => false, onResumeSaved });
    await p.receiverSession.engine.waitForProtocol();

    // Complete a 1-file batch
    const batchId = randomUUID(),
      permitId = randomUUID(),
      id1 = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId,
      batchId,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId,
      permitId,
      entries: [{ transferId: id1, name: 'done.bin', size: 3 }]
    });
    await p.receiverSession.batch.accept();
    await p.receiverStorage.api.create({
      protocolVersion: 2,
      transferId: id1,
      size: 3,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'done.bin',
      mimeType: '',
      lastModified: 1
    });
    await p.receiverStorage.api.setStage(id1, 'verified');
    p.receiverStorage.records.get(id1)!.checkpoint = { durableOffset: 3, nextBlockIndex: 1 };
    p.receiverSession.batch.onFileProgress({
      transferId: id1,
      stage: 'verified',
      bytesQueued: 3,
      bytesReceived: 3,
      durableOffset: 3,
      totalBytes: 3,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    await vi.waitFor(() => expect(p.receiverSession.batch.snapshot?.stage).toBe('done'));
    markSpy.mockClear();

    // Now perform a standalone resume save on mobile
    const idStandalone = randomUUID();
    const rec: TransferRecord = {
      schemaVersion: 1,
      manifest: {
        protocolVersion: 2,
        transferId: idStandalone,
        size: 2 * 1048576,
        fastFingerprint: 'b'.repeat(64),
        integrityBlockSize: 1048576,
        name: 'standalone.bin',
        mimeType: '',
        lastModified: 1
      },
      checkpoint: { durableOffset: 1048576, nextBlockIndex: 1 },
      stage: 'paused',
      updatedAt: Date.now(),
      locator: `${idStandalone}.partial`
    };
    await p.receiverStorage.api.create(rec.manifest);
    p.receiverStorage.records.get(idStandalone)!.checkpoint = {
      durableOffset: 1048576,
      nextBlockIndex: 1
    };
    await p.receiverSession.batch.resumeRecord(rec);

    await p.receiverStorage.api.setStage(idStandalone, 'verified');
    p.receiverStorage.records.get(idStandalone)!.checkpoint = {
      durableOffset: 2 * 1048576,
      nextBlockIndex: 2
    };
    p.receiverSession.batch.onFileProgress({
      transferId: idStandalone,
      stage: 'verified',
      bytesQueued: 2 * 1048576,
      bytesReceived: 2 * 1048576,
      durableOffset: 2 * 1048576,
      totalBytes: 2 * 1048576,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    await vi.waitFor(() => expect(onResumeSaved).toHaveBeenCalledWith(idStandalone));
    expect(markSpy).not.toHaveBeenCalled();

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });

  it('forwards_onResumeAvailable_and_onContinueInterrupted', async () => {
    const onResumeAvailable = vi.fn();
    const onContinueInterrupted = vi.fn();
    const p = pairSessions({
      canChooseDirectory: () => false,
      onResumeAvailable,
      onContinueInterrupted
    });
    await p.senderSession.engine.waitForProtocol();

    const available = [
      { transferId: randomUUID(), name: 'partial.bin', size: 2048, durableOffset: 1024 }
    ];
    p.senderSession.engine.sendResumeAvailable(available);
    await vi.waitFor(() => expect(onResumeAvailable).toHaveBeenCalledWith(available));

    const batchId = randomUUID(),
      permitId = randomUUID(),
      id1 = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId,
      batchId,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId,
      permitId,
      entries: [{ transferId: id1, name: 'interrupted.bin', size: 1024 }]
    });
    await p.receiverSession.batch.accept();
    p.receiverSession.batch.onFileProgress({
      transferId: id1,
      stage: 'failed',
      bytesQueued: 512,
      bytesReceived: 512,
      durableOffset: 512,
      totalBytes: 1024,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_CONTINUE',
      epoch: p.epoch,
      batchId,
      index: 0
    });
    expect(onContinueInterrupted).toHaveBeenCalledExactlyOnceWith(id1);

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });

  it('batch_cancel_false_discards_stopped_or_verified_partial_record_from_storage', async () => {
    const p = pairSessions();
    await p.receiverSession.engine.waitForProtocol();

    const batchId = randomUUID(),
      permitId = randomUUID(),
      id1 = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId,
      batchId,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId,
      permitId,
      entries: [{ transferId: id1, name: 'discard-me.bin', size: 3 }]
    });
    await p.receiverSession.batch.accept();

    await p.receiverStorage.api.create({
      protocolVersion: 2,
      transferId: id1,
      size: 3,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'discard-me.bin',
      mimeType: '',
      lastModified: 1
    });
    p.receiverStorage.records.get(id1)!.checkpoint = { durableOffset: 2, nextBlockIndex: 0 };
    p.receiverSession.batch.onFileProgress({
      transferId: id1,
      stage: 'failed',
      bytesQueued: 2,
      bytesReceived: 2,
      durableOffset: 2,
      totalBytes: 3,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    expect(p.receiverSession.batch.snapshot?.stage).toBe('stopped');
    expect(await p.receiverStorage.api.get(id1)).not.toBeNull();

    await p.receiverSession.batch.cancel(false);
    expect(await p.receiverStorage.api.get(id1)).toBeNull();

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });
});
