import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createBatchController, type BatchDependencies } from './batch-controller';
import { BATCH_AUTHORITY_GRACE_MS, BATCH_CONSENT_MS, type BatchMessage } from './batch-types';
import type { TransferProgress } from './protocol-types';
import type { TransferRecord } from '../storage/storage-types';

afterEach(() => vi.useRealTimers());
const epoch = randomUUID();
const sessionId = randomUUID(),
  owner = randomUUID(),
  guest = randomUUID();
const folder = { kind: 'directory' } as FileSystemDirectoryHandle;
const file = () => new File([new Uint8Array([1, 2, 3])], 'Ảnh.bin');

function fixture(ownerSide = false) {
  const send = vi.fn<(message: BatchMessage) => void>();
  const identity = {
    sessionId,
    localActorId: ownerSide ? owner : guest,
    remoteActorId: ownerSide ? guest : owner,
    role: ownerSide ? ('owner' as const) : ('guest' as const)
  };
  const chooseDirectory = vi.fn<() => Promise<FileSystemDirectoryHandle | null>>(
    async () => folder
  );
  const deps: BatchDependencies = {
    epoch,
    identity,
    send,
    chooseDirectory,
    canAuthorize: () => true,
    canChooseDirectory: () => true,
    waitForProtocol: async () => {},
    maxMessageBytes: () => 16_384,
    id: randomUUID,
    authorizeBatchOffer: async batchId => ({ ...permit(batchId, false) })
  };
  const controller = createBatchController(deps);
  function permit(batchId: string, incoming = true) {
    return {
      permitId: randomUUID(),
      batchId,
      sessionId,
      senderId: incoming ? identity.remoteActorId : identity.localActorId,
      receiverId: incoming ? identity.localActorId : identity.remoteActorId,
      expiresAt: new Date(Date.now() + 10000).toISOString()
    };
  }
  function offer() {
    const batchId = randomUUID(),
      allowed = permit(batchId);
    controller.onPermit(allowed);
    controller.onControl({
      type: 'BATCH_OFFER',
      epoch,
      batchId,
      permitId: allowed.permitId,
      entries: [{ transferId: randomUUID(), name: 'Ảnh.bin', size: 3 }]
    });
    return batchId;
  }
  return { controller, chooseDirectory, send, offer, permit, deps };
}

it('content_credit_is_zero_until_directory_accept', async () => {
  const f = fixture();
  const id = f.offer();
  expect(f.controller.snapshot?.stage).toBe('awaiting-consent');
  expect(f.send).not.toHaveBeenCalled();
  expect(
    f.controller.allowsFile({
      transferId: f.controller.snapshot!.entries[0]!.transferId,
      name: 'Ảnh.bin',
      size: 3
    })
  ).toBe(false);
  await f.controller.accept();
  expect(f.chooseDirectory).toHaveBeenCalledOnce();
  expect(f.send).toHaveBeenCalledWith({ type: 'BATCH_ACCEPT', epoch, batchId: id });
  expect(f.controller.snapshot?.stage).toBe('transferring');
  f.controller.dispose();
});

it.each(['timeout', 'cancel', 'epoch'])('late_picker_after_%s_is_ignored', async invalidated => {
  vi.useFakeTimers();
  const f = fixture();
  const id = f.offer();
  let selected!: (value: FileSystemDirectoryHandle) => void;
  f.chooseDirectory.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        selected = resolve;
      })
  );
  const accepting = f.controller.accept();
  if (invalidated === 'timeout') vi.advanceTimersByTime(BATCH_CONSENT_MS);
  else if (invalidated === 'cancel')
    f.controller.onControl({ type: 'BATCH_CANCEL', epoch, batchId: id });
  else f.controller.dispose();
  selected(folder);
  await accepting;
  expect(f.controller.snapshot?.stage).toBe(
    invalidated === 'timeout'
      ? 'rejected'
      : invalidated === 'cancel'
        ? 'cancelled'
        : 'choosing-directory'
  );
  expect(f.send).not.toHaveBeenCalledWith({ type: 'BATCH_ACCEPT', epoch, batchId: id });
  f.controller.dispose();
});

it('both_sides_offer_owner_wins', async () => {
  const f = fixture();
  await f.controller.offer([file()]);
  const local = f.controller.snapshot!.batchId;
  const remote = f.offer();
  expect(f.controller.snapshot?.batchId).toBe(remote);
  expect(f.send).toHaveBeenCalledWith({ type: 'BATCH_CANCEL', epoch, batchId: local });
  f.controller.dispose();
});

it('picker_cancel_leaves_offer_pending', async () => {
  const f = fixture();
  f.offer();
  f.chooseDirectory.mockResolvedValueOnce(null);
  await f.controller.accept();
  expect(f.controller.snapshot?.stage).toBe('awaiting-consent');
  expect(f.send).not.toHaveBeenCalled();
  f.controller.reject();
  expect(f.controller.snapshot?.stage).toBe('rejected');
  f.controller.dispose();
});

it('a_cancelled_offer_cannot_be_restored_by_a_delayed_permit', () => {
  const f = fixture(),
    batchId = randomUUID(),
    permit = f.permit(batchId);
  const offer = {
    type: 'BATCH_OFFER' as const,
    epoch,
    batchId,
    permitId: permit.permitId,
    entries: [{ transferId: randomUUID(), name: 'late.bin', size: 3 }]
  };
  f.controller.onControl(offer);
  f.controller.onControl({ type: 'BATCH_CANCEL', epoch, batchId });
  f.controller.onPermit(permit);
  expect(f.controller.snapshot).toBeNull();
  f.controller.dispose();
});

it('sender_rejects_late_acceptance_before_the_delayed_timer_runs', async () => {
  const f = fixture();
  let now = Date.now();
  f.deps.now = () => now;
  const controller = createBatchController(f.deps),
    start = vi.fn(async () => {});
  f.deps.file = {
    start,
    cancel: async () => {},
    save: async () => '',
    requestResume: async () => {}
  };
  await controller.offer([file()]);
  now += BATCH_CONSENT_MS;
  controller.onControl({ type: 'BATCH_ACCEPT', epoch, batchId: controller.snapshot!.batchId });
  expect(start).not.toHaveBeenCalled();
  expect(controller.snapshot).toMatchObject({ stage: 'rejected', reason: 'BATCH_EXPIRED' });
  controller.dispose();
});

it('unsupported_picker_never_accepts', async () => {
  const f = fixture();
  f.deps.canChooseDirectory = () => false;
  f.offer();
  await expect(f.controller.accept()).rejects.toThrow('DIRECTORY_PICKER_UNSUPPORTED');
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
  f.controller.dispose();
});

const progress = (id: string, stage: TransferProgress['stage']): TransferProgress => ({
  transferId: id,
  stage,
  bytesQueued: 3,
  bytesReceived: 3,
  durableOffset: 3,
  totalBytes: 3,
  bytesPerSecond: null,
  etaSeconds: null,
  updatedAt: Date.now()
});
it('a_lost_saved_notification_keeps_the_committed_local_result', async () => {
  const f = fixture(),
    batchId = randomUUID(),
    permit = f.permit(batchId),
    transferId = randomUUID();
  const save = vi.fn(async () => 'first.bin');
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save,
    requestResume: async () => {}
  };
  f.controller.onPermit(permit);
  f.controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: permit.permitId,
    entries: [
      { transferId, name: 'first.bin', size: 3 },
      { transferId: randomUUID(), name: 'second.bin', size: 3 }
    ]
  });
  await f.controller.accept();
  f.send.mockImplementation(message => {
    if (message.type === 'BATCH_FILE_SAVED') throw new Error('CHANNEL_CLOSED');
  });
  f.controller.onFileProgress(progress(transferId, 'verified'));
  await vi.waitFor(() =>
    expect(f.controller.snapshot).toMatchObject({
      stage: 'stopped',
      currentIndex: 1,
      entries: [{ stage: 'saved', savedFileName: 'first.bin' }, { stage: 'queued' }]
    })
  );
  await f.controller.retrySave();
  expect(save).toHaveBeenCalledOnce();
  f.controller.dispose();
});
it('resumed_record_requires_directory_before_receiving', async () => {
  const f = fixture();
  const requestResume = vi.fn(async () => {});
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save: async () => '',
    requestResume
  };
  const record = { manifest: { transferId: randomUUID() } } as TransferRecord;
  f.chooseDirectory.mockResolvedValueOnce(null);
  await f.controller.resumeRecord(record);
  expect(requestResume).not.toHaveBeenCalled();
  await f.controller.resumeRecord(record);
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);
  f.controller.dispose();
});

it('second_file_stays_queued_until_matching_saved_message', async () => {
  const f = fixture();
  const start = vi.fn(async () => {});
  f.deps.file = {
    start,
    cancel: async () => {},
    save: async () => '',
    requestResume: async () => {}
  };
  await f.controller.offer([file(), file(), new File([], 'empty')]);
  const { batchId, entries } = f.controller.snapshot!;
  f.controller.onControl({ type: 'BATCH_ACCEPT', epoch, batchId });
  expect(start).toHaveBeenCalledExactlyOnceWith(expect.any(File), entries[0]!.transferId);
  f.controller.onFileProgress(progress(entries[0]!.transferId, 'verified'));
  f.controller.onControl({
    type: 'BATCH_FILE_SAVED',
    epoch,
    batchId,
    index: 1,
    transferId: entries[1]!.transferId
  });
  f.controller.onControl({
    type: 'BATCH_FILE_SAVED',
    epoch: randomUUID(),
    batchId,
    index: 0,
    transferId: entries[0]!.transferId
  });
  expect(start).toHaveBeenCalledTimes(1);
  f.controller.onControl({
    type: 'BATCH_FILE_SAVED',
    epoch,
    batchId,
    index: 0,
    transferId: entries[0]!.transferId
  });
  expect(start).toHaveBeenCalledTimes(2);
  f.controller.onControl({
    type: 'BATCH_FILE_SAVED',
    epoch,
    batchId,
    index: 0,
    transferId: entries[0]!.transferId
  });
  expect(start).toHaveBeenCalledTimes(2);
  f.controller.dispose();
});

it.each([false, true])(
  'control_loss_requires_explicit_resume even if signaling already recovered=%s',
  async recoverEarly => {
    const f = fixture();
    let online = true;
    f.deps.canAuthorize = () => online;
    const start = vi.fn(async () => {});
    f.deps.file = {
      start,
      cancel: async () => {},
      save: async () => '',
      requestResume: async () => {}
    };
    await f.controller.offer([file(), file()]);
    const { batchId, entries } = f.controller.snapshot!;
    f.controller.onControl({ type: 'BATCH_ACCEPT', epoch, batchId });
    f.controller.onFileProgress(progress(entries[0]!.transferId, 'transferring'));
    online = false;
    f.controller.handleAuthorityChange();
    if (recoverEarly) {
      online = true;
      f.controller.handleAuthorityChange();
    }
    f.controller.onFileProgress(progress(entries[0]!.transferId, 'verified'));
    f.controller.onControl({
      type: 'BATCH_FILE_SAVED',
      epoch,
      batchId,
      index: 0,
      transferId: entries[0]!.transferId
    });
    expect(start).toHaveBeenCalledTimes(1);
    expect(f.controller.snapshot).toMatchObject({
      stage: 'stopped',
      currentIndex: 1,
      reason: 'CONTROL_UNAVAILABLE'
    });
    online = true;
    f.controller.handleAuthorityChange();
    expect(start).toHaveBeenCalledTimes(1);
    await f.controller.resumeQueue();
    expect(start).toHaveBeenCalledTimes(2);
    f.controller.dispose();
  }
);

it('sender_resumes_at_next_incomplete_file_upon_BATCH_RESUME', async () => {
  const f = fixture();
  const start = vi.fn(async () => {});
  f.deps.file = {
    start,
    cancel: async () => {},
    save: async () => '',
    requestResume: async () => {}
  };
  await f.controller.offer([file(), file(), file()]);
  const { batchId, entries } = f.controller.snapshot!;
  f.controller.onControl({ type: 'BATCH_RESUME', epoch, batchId, completedIndices: [0] });
  expect(f.controller.snapshot?.entries[0]!.stage).toBe('saved');
  expect(f.controller.snapshot?.currentIndex).toBe(1);
  expect(start).toHaveBeenCalledWith(expect.any(File), entries[1]!.transferId);
  f.controller.dispose();
});

it('getFile_returns_file_by_transfer_id_for_sender', async () => {
  const f = fixture(true);
  const file1 = new File([new Uint8Array([1, 2, 3])], 'doc1.txt');
  const file2 = new File([new Uint8Array([4, 5, 6])], 'photo2.png');
  await f.controller.offer([file1, file2]);
  const entries = f.controller.snapshot!.entries;
  expect(f.controller.getFile(entries[0]!.transferId)).toBe(file1);
  expect(f.controller.getFile(entries[1]!.transferId)).toBe(file2);
  expect(f.controller.getFile('unknown')).toBeUndefined();

  // Complete batch to stage 'done'
  f.controller.onControl({ type: 'BATCH_ACCEPT', epoch, batchId: f.controller.snapshot!.batchId });
  f.controller.onControl({
    type: 'BATCH_FILE_SAVED',
    epoch,
    batchId: f.controller.snapshot!.batchId,
    index: 0,
    transferId: entries[0]!.transferId
  });
  f.controller.onFileProgress({
    transferId: entries[0]!.transferId,
    bytesQueued: 3,
    bytesReceived: 3,
    durableOffset: 3,
    totalBytes: 3,
    stage: 'verified',
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  f.controller.onControl({
    type: 'BATCH_FILE_SAVED',
    epoch,
    batchId: f.controller.snapshot!.batchId,
    index: 1,
    transferId: entries[1]!.transferId
  });
  f.controller.onFileProgress({
    transferId: entries[1]!.transferId,
    bytesQueued: 3,
    bytesReceived: 3,
    durableOffset: 3,
    totalBytes: 3,
    stage: 'verified',
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  expect(f.controller.snapshot?.stage).toBe('done');
  expect(f.controller.getFile(entries[0]!.transferId)).toBe(file1);
  expect(f.controller.getFile(entries[1]!.transferId)).toBe(file2);

  f.controller.dispose();
});

it('resumeRecord_supports_mobile_fallback_without_directory_picker', async () => {
  const f = fixture();
  f.deps.canChooseDirectory = () => false;
  f.deps.allowMobileFallback = true;
  const requestResume = vi.fn(async () => {});
  const save = vi.fn(async () => 'mobile-resume.bin');
  const onResumeSaved = vi.fn();
  f.deps.onResumeSaved = onResumeSaved;
  f.deps.file = { start: async () => {}, cancel: async () => {}, save, requestResume };
  const transferId = randomUUID();
  const record = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId,
      size: 1024,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'mobile-resume.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 512, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${transferId}.partial`
  } as TransferRecord;

  await f.controller.resumeRecord(record);
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);

  f.controller.onFileProgress(progress(transferId, 'verified'));
  await vi.waitFor(() =>
    expect(save).toHaveBeenCalledWith(transferId, undefined, expect.any(AbortSignal))
  );
  await vi.waitFor(() => expect(onResumeSaved).toHaveBeenCalledWith(transferId));
  f.controller.dispose();
});

it('resumeRecord_rejects_when_mobile_fallback_disabled_and_no_picker', async () => {
  const f = fixture();
  f.deps.canChooseDirectory = () => false;
  f.deps.allowMobileFallback = false;
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save: async () => '',
    requestResume: async () => {}
  };
  const record = { manifest: { transferId: randomUUID() } } as TransferRecord;
  await expect(f.controller.resumeRecord(record)).rejects.toThrow('DIRECTORY_PICKER_UNSUPPORTED');
  f.controller.dispose();
});

it('resumeQueue_sends_BATCH_CONTINUE_even_when_current_file_has_durableOffset', async () => {
  const f = fixture(true);
  const start = vi.fn(async () => {});
  f.deps.file = {
    start,
    cancel: async () => {},
    save: async () => '',
    requestResume: async () => {}
  };
  await f.controller.offer([file(), file()]);
  const { batchId, entries } = f.controller.snapshot!;
  f.controller.onControl({ type: 'BATCH_ACCEPT', epoch, batchId });
  f.controller.onFileProgress({
    transferId: entries[0]!.transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  expect(f.controller.snapshot?.stage).toBe('stopped');
  await f.controller.resumeQueue();
  expect(f.send).toHaveBeenCalledWith({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  expect(f.controller.snapshot?.stage).toBe('transferring');
  expect(start).toHaveBeenCalledTimes(1);
  f.controller.dispose();
});

it('receiver_BATCH_CONTINUE_invokes_onContinueInterrupted_when_current_item_has_durableOffset', async () => {
  const f = fixture();
  const onContinueInterrupted = vi.fn();
  f.deps.onContinueInterrupted = onContinueInterrupted;
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    transferId = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId, name: 'a.bin', size: 1024 }]
  });
  await controller.accept();
  controller.onFileProgress({
    transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  expect(controller.snapshot?.stage).toBe('stopped');
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  expect(onContinueInterrupted).toHaveBeenCalledWith(transferId);
  expect(controller.snapshot?.stage).toBe('transferring');
  controller.dispose();
});

it('resumeRecord_reuses_batch_directory_after_BATCH_CONTINUE_without_calling_chooseDirectory', async () => {
  const f = fixture();
  const onContinueInterrupted = vi.fn();
  const requestResume = vi.fn(async () => {});
  const queryPermission = vi.fn(async () => 'granted' as PermissionState);
  const dirWithPerm = {
    kind: 'directory',
    name: 'Downloads',
    queryPermission
  } as unknown as FileSystemDirectoryHandle;
  f.chooseDirectory.mockResolvedValueOnce(dirWithPerm);
  f.deps.onContinueInterrupted = onContinueInterrupted;
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save: async () => '',
    requestResume
  };
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    transferId = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId, name: 'a.bin', size: 1024 }]
  });
  await controller.accept();
  expect(f.chooseDirectory).toHaveBeenCalledTimes(1);

  controller.onFileProgress({
    transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  expect(controller.snapshot?.stage).toBe('stopped');

  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  expect(onContinueInterrupted).toHaveBeenCalledExactlyOnceWith(transferId);
  expect(controller.snapshot?.stage).toBe('transferring');

  const record = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId,
      size: 1024,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'a.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 512, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${transferId}.partial`
  } as TransferRecord;

  await controller.resumeRecord(record);
  expect(queryPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
  expect(f.chooseDirectory).toHaveBeenCalledTimes(1);
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);
  expect(controller.currentDirectory).toBe(dirWithPerm);
  controller.dispose();
});

it('resumeRecord_falls_back_to_chooseDirectory_when_batch_directory_permission_revoked', async () => {
  const f = fixture();
  const requestResume = vi.fn(async () => {});
  const queryPermission = vi.fn(async () => 'prompt' as PermissionState);
  const staleDir = {
    kind: 'directory',
    name: 'OldDownloads',
    queryPermission
  } as unknown as FileSystemDirectoryHandle;
  const freshDir = {
    kind: 'directory',
    name: 'NewDownloads'
  } as unknown as FileSystemDirectoryHandle;
  f.chooseDirectory.mockResolvedValueOnce(staleDir).mockResolvedValueOnce(freshDir);
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save: async () => '',
    requestResume
  };
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    transferId = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId, name: 'a.bin', size: 1024 }]
  });
  await controller.accept();

  controller.onFileProgress({
    transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });

  const record = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId,
      size: 1024,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'a.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 512, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${transferId}.partial`
  } as TransferRecord;

  await controller.resumeRecord(record);
  expect(queryPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
  expect(f.chooseDirectory).toHaveBeenCalledTimes(2);
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);
  expect(controller.currentDirectory).toBe(freshDir);
  controller.dispose();
});

it('saveCurrent_calls_file_save_with_undefined_directory_on_mobile_and_withinBatch_resume', async () => {
  const f = fixture();
  f.deps.canChooseDirectory = () => false;
  f.deps.allowMobileFallback = true;
  const save = vi.fn(async (id: string) => (id ? 'saved.bin' : ''));
  const requestResume = vi.fn(async () => {});
  f.deps.file = { start: async () => {}, cancel: async () => {}, save, requestResume };
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    id1 = randomUUID(),
    id2 = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [
      { transferId: id1, name: 'mobile1.bin', size: 3 },
      { transferId: id2, name: 'mobile2.bin', size: 1024 }
    ]
  });
  await controller.accept();
  controller.onFileProgress(progress(id1, 'verified'));
  await vi.waitFor(() =>
    expect(save).toHaveBeenCalledWith(id1, undefined, expect.any(AbortSignal))
  );
  await vi.waitFor(() =>
    expect(controller.snapshot).toMatchObject({
      stage: 'transferring',
      currentIndex: 1,
      entries: [{ stage: 'saved', savedFileName: 'saved.bin' }, { stage: 'queued' }]
    })
  );

  controller.onFileProgress({
    transferId: id2,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  expect(controller.snapshot?.stage).toBe('stopped');

  const record = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId: id2,
      size: 1024,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'mobile2.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 512, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${id2}.partial`
  } as TransferRecord;
  await controller.resumeRecord(record);
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);
  controller.onFileProgress({
    transferId: id2,
    stage: 'verified',
    bytesQueued: 1024,
    bytesReceived: 1024,
    durableOffset: 1024,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  await vi.waitFor(() =>
    expect(save).toHaveBeenCalledWith(id2, undefined, expect.any(AbortSignal))
  );
  await vi.waitFor(() => expect(controller.snapshot?.stage).toBe('done'));
  controller.dispose();
});

it('retrySave_uses_mobile_fallback_without_picker_when_enabled', async () => {
  const f = fixture();
  f.deps.canChooseDirectory = () => false;
  f.deps.allowMobileFallback = true;
  const save = vi.fn(async () => 'mobile-retry.bin');
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save,
    requestResume: async () => {}
  };
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    id = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId: id, name: 'mobile-retry.bin', size: 3 }]
  });
  await controller.accept();
  save.mockRejectedValueOnce(new Error('EXPORT_FAILED'));
  controller.onFileProgress(progress(id, 'verified'));
  await vi.waitFor(() =>
    expect(controller.snapshot).toMatchObject({ stage: 'stopped', reason: 'EXPORT_FAILED' })
  );

  save.mockResolvedValueOnce('mobile-retry.bin');
  await controller.retrySave();
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(id, undefined, expect.any(AbortSignal));
  expect(controller.snapshot?.stage).toBe('done');
  controller.dispose();
});

it('receiver_BATCH_CONTINUE_supports_mobile_fallback_when_picker_unavailable_and_ignores_desktop_without_directory', async () => {
  const f = fixture();
  let canPick = false;
  const onContinueInterrupted = vi.fn();
  f.deps.canChooseDirectory = () => canPick;
  f.deps.allowMobileFallback = true;
  f.deps.onContinueInterrupted = onContinueInterrupted;
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    transferId = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId, name: 'm.bin', size: 1024 }]
  });
  await controller.accept();

  controller.onFileProgress({
    transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  expect(controller.snapshot?.stage).toBe('stopped');

  // Desktop mode (canPick=true) without batch.directory must ignore BATCH_CONTINUE
  canPick = true;
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  expect(controller.snapshot?.stage).toBe('stopped');
  expect(onContinueInterrupted).not.toHaveBeenCalled();

  // Mobile mode (canPick=false, allowMobileFallback=true) transitions and invokes onContinueInterrupted
  canPick = false;
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  expect(controller.snapshot?.stage).toBe('transferring');
  expect(onContinueInterrupted).toHaveBeenCalledExactlyOnceWith(transferId);
  controller.dispose();
});

it('receiver_BATCH_CONTINUE_does_not_invoke_onContinueInterrupted_when_zero_offset_verified_or_wrong_index', async () => {
  const f = fixture();
  const onContinueInterrupted = vi.fn();
  f.deps.onContinueInterrupted = onContinueInterrupted;
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    id0 = randomUUID(),
    id1 = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [
      { transferId: id0, name: 'a.bin', size: 1024 },
      { transferId: id1, name: 'b.bin', size: 1024 }
    ]
  });
  await controller.accept();

  // Wrong index ignored while stopped at index 0
  controller.onFileProgress({
    transferId: id0,
    stage: 'failed',
    bytesQueued: 0,
    bytesReceived: 0,
    durableOffset: 0,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 1 });
  expect(controller.snapshot?.stage).toBe('stopped');
  expect(onContinueInterrupted).not.toHaveBeenCalled();

  // Matching index with durableOffset === 0 transitions without calling onContinueInterrupted
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  expect(controller.snapshot?.stage).toBe('transferring');
  expect(onContinueInterrupted).not.toHaveBeenCalled();

  // Verified item stopped on EXPORT_FAILED must not call onContinueInterrupted
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save: async () => {
      throw new Error('EXPORT_FAILED');
    },
    requestResume: async () => {}
  };
  controller.onFileProgress({
    transferId: id0,
    stage: 'verified',
    bytesQueued: 1024,
    bytesReceived: 1024,
    durableOffset: 1024,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  await vi.waitFor(() => expect(controller.snapshot?.stage).toBe('stopped'));
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  expect(controller.snapshot?.stage).toBe('transferring');
  expect(onContinueInterrupted).not.toHaveBeenCalled();
  controller.dispose();
});

it('concurrent_resumeRecord_throws_BATCH_BUSY_without_disrupting_active_withinBatch_resume', async () => {
  const f = fixture();
  let releaseResume!: () => void;
  const requestResume = vi.fn(
    () =>
      new Promise<void>(resolve => {
        releaseResume = resolve;
      })
  );
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save: async () => 'a.bin',
    requestResume
  };
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    transferId = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId, name: 'a.bin', size: 1024 }]
  });
  await controller.accept();
  controller.onFileProgress({
    transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });

  const record = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId,
      size: 1024,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'a.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 512, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${transferId}.partial`
  } as TransferRecord;

  const first = controller.resumeRecord(record);
  await vi.waitFor(() => expect(requestResume).toHaveBeenCalledTimes(1));
  await expect(controller.resumeRecord(record)).rejects.toThrow('BATCH_BUSY');

  releaseResume();
  await first;
  expect(controller.snapshot?.stage).toBe('transferring');
  controller.onFileProgress({
    transferId,
    stage: 'verified',
    bytesQueued: 1024,
    bytesReceived: 1024,
    durableOffset: 1024,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  await vi.waitFor(() => expect(controller.snapshot?.stage).toBe('done'));
  controller.dispose();
});

it('resumeRecord_picker_cancel_stops_withinBatch_transferring_batch', async () => {
  const f = fixture();
  const requestResume = vi.fn(async () => {});
  const staleDir = {
    kind: 'directory',
    name: 'Old',
    queryPermission: async () => 'prompt' as PermissionState
  } as unknown as FileSystemDirectoryHandle;
  f.chooseDirectory.mockResolvedValueOnce(staleDir).mockResolvedValueOnce(null);
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save: async () => '',
    requestResume
  };
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    transferId = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId, name: 'a.bin', size: 1024 }]
  });
  await controller.accept();
  controller.onFileProgress({
    transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  expect(controller.snapshot?.stage).toBe('transferring');

  const record = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId,
      size: 1024,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'a.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 512, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${transferId}.partial`
  } as TransferRecord;

  await controller.resumeRecord(record);
  expect(requestResume).not.toHaveBeenCalled();
  expect(controller.snapshot).toMatchObject({
    stage: 'stopped',
    reason: 'DIRECTORY_PERMISSION_DENIED'
  });
  expect(f.send).toHaveBeenCalledWith({
    type: 'BATCH_STOP',
    epoch,
    batchId,
    index: 0,
    code: 'DIRECTORY_PERMISSION_DENIED'
  });
  controller.dispose();
});

it('resumeRecord_queryPermission_rejection_falls_back_to_chooseDirectory', async () => {
  const f = fixture();
  const requestResume = vi.fn(async () => {});
  const badDir = {
    kind: 'directory',
    name: 'Bad',
    queryPermission: async () => {
      throw new Error('PERMISSION_CHECK_FAILED');
    }
  } as unknown as FileSystemDirectoryHandle;
  const freshDir = { kind: 'directory', name: 'Fresh' } as unknown as FileSystemDirectoryHandle;
  f.chooseDirectory.mockResolvedValueOnce(badDir).mockResolvedValueOnce(freshDir);
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save: async () => '',
    requestResume
  };
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    transferId = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId, name: 'a.bin', size: 1024 }]
  });
  await controller.accept();
  controller.onFileProgress({
    transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });

  const record = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId,
      size: 1024,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'a.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 512, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${transferId}.partial`
  } as TransferRecord;

  await controller.resumeRecord(record);
  expect(f.chooseDirectory).toHaveBeenCalledTimes(2);
  expect(controller.currentDirectory).toBe(freshDir);
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);
  controller.dispose();
});

it('onResumeOffer_clears_holdQueue_so_next_file_starts_after_resumed_file_saves', async () => {
  const f = fixture(true);
  let online = true;
  f.deps.canAuthorize = () => online;
  const start = vi.fn(async () => {});
  f.deps.file = {
    start,
    cancel: async () => {},
    save: async () => '',
    requestResume: async () => {}
  };
  await f.controller.offer([file(), file()]);
  const { batchId, entries } = f.controller.snapshot!;
  f.controller.onControl({ type: 'BATCH_ACCEPT', epoch, batchId });

  // Trigger holdQueue via authority drop during first file, then fail file
  online = false;
  f.controller.handleAuthorityChange();
  f.controller.onFileProgress({
    transferId: entries[0]!.transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  expect(f.controller.snapshot?.stage).toBe('stopped');

  online = true;
  f.controller.handleAuthorityChange();
  f.controller.onResumeOffer({
    manifest: { transferId: entries[0]!.transferId }
  } as TransferRecord);
  expect(f.controller.snapshot?.stage).toBe('transferring');

  f.controller.onFileProgress(progress(entries[0]!.transferId, 'verified'));
  f.controller.onControl({
    type: 'BATCH_FILE_SAVED',
    epoch,
    batchId,
    index: 0,
    transferId: entries[0]!.transferId
  });
  expect(f.controller.snapshot?.stage).toBe('transferring');
  expect(start).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenLastCalledWith(expect.any(File), entries[1]!.transferId);
  f.controller.dispose();
});

it('receiver_BATCH_CONTINUE_stops_batch_if_onContinueInterrupted_rejects', async () => {
  const f = fixture();
  const err = new Error('Permission denied');
  err.name = 'NotAllowedError';
  f.deps.onContinueInterrupted = vi.fn(async () => {
    throw err;
  });
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    transferId = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId, name: 'a.bin', size: 1024 }]
  });
  await controller.accept();
  controller.onFileProgress({
    transferId,
    stage: 'failed',
    bytesQueued: 512,
    bytesReceived: 512,
    durableOffset: 512,
    totalBytes: 1024,
    bytesPerSecond: null,
    etaSeconds: null,
    updatedAt: Date.now()
  });
  expect(controller.snapshot?.stage).toBe('stopped');

  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  await vi.waitFor(() =>
    expect(controller.snapshot).toMatchObject({
      stage: 'stopped',
      reason: 'DIRECTORY_PERMISSION_DENIED'
    })
  );
  expect(f.send).toHaveBeenCalledWith({
    type: 'BATCH_STOP',
    epoch,
    batchId,
    index: 0,
    code: 'DIRECTORY_PERMISSION_DENIED'
  });
  controller.dispose();
});

it('resumeRecord_uses_cached_directory_without_picker_when_allowPicker_is_false', async () => {
  const f = fixture();
  const requestResume = vi.fn(async () => {});
  const save = vi.fn(async () => 'cached.bin');
  f.deps.file = { start: async () => {}, cancel: async () => {}, save, requestResume };
  const queryPermission = vi.fn(async () => 'granted' as PermissionState);
  const cachedDir = {
    kind: 'directory',
    name: 'Cached',
    queryPermission
  } as unknown as FileSystemDirectoryHandle;
  const transferId = randomUUID();
  const record = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId,
      size: 1024,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'cached.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 512, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${transferId}.partial`
  } as TransferRecord;

  const started = await f.controller.resumeRecord(record, {
    directory: cachedDir,
    allowPicker: false
  });
  expect(started).toBe(true);
  expect(queryPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);

  f.controller.onFileProgress(progress(transferId, 'verified'));
  await vi.waitFor(() =>
    expect(save).toHaveBeenCalledWith(transferId, cachedDir, expect.any(AbortSignal))
  );

  // Sandbox handle without queryPermission is also accepted without invoking chooseDirectory
  const sandboxDir = { kind: 'directory', name: 'Sandbox' } as unknown as FileSystemDirectoryHandle;
  const id2 = randomUUID();
  const record2 = { ...record, manifest: { ...record.manifest, transferId: id2 } };
  const started2 = await f.controller.resumeRecord(record2, {
    directory: sandboxDir,
    allowPicker: false
  });
  expect(started2).toBe(true);
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  f.controller.dispose();
});

it('resumeRecord_returns_false_cleanly_when_allowPicker_is_false_and_no_granted_directory', async () => {
  const f = fixture();
  const requestResume = vi.fn(async () => {});
  f.deps.file = {
    start: async () => {},
    cancel: async () => {},
    save: async () => '',
    requestResume
  };
  const transferId = randomUUID();
  const record = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId,
      size: 1024,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'no-perm.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 512, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${transferId}.partial`
  } as TransferRecord;

  // Null directory
  await expect(
    f.controller.resumeRecord(record, { directory: null, allowPicker: false })
  ).resolves.toBe(false);
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(requestResume).not.toHaveBeenCalled();

  // Revoked directory permission ('prompt')
  const revokedDir = {
    kind: 'directory',
    name: 'Revoked',
    queryPermission: async () => 'prompt' as PermissionState
  } as unknown as FileSystemDirectoryHandle;
  await expect(
    f.controller.resumeRecord(record, { directory: revokedDir, allowPicker: false })
  ).resolves.toBe(false);
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(requestResume).not.toHaveBeenCalled();

  // Throwing queryPermission
  const throwingDir = {
    kind: 'directory',
    name: 'Throwing',
    queryPermission: async () => {
      throw new Error('SECURITY');
    }
  } as unknown as FileSystemDirectoryHandle;
  await expect(
    f.controller.resumeRecord(record, { directory: throwingDir, allowPicker: false })
  ).resolves.toBe(false);
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(requestResume).not.toHaveBeenCalled();

  await expect(f.controller.canResumeWithoutPicker(transferId, null)).resolves.toBe(false);
  await expect(f.controller.canResumeWithoutPicker(transferId, revokedDir)).resolves.toBe(false);
  await expect(f.controller.canResumeWithoutPicker(transferId, throwingDir)).resolves.toBe(false);
  const grantedDir = {
    kind: 'directory',
    name: 'Granted',
    queryPermission: async () => 'granted' as PermissionState
  } as unknown as FileSystemDirectoryHandle;
  await expect(f.controller.canResumeWithoutPicker(transferId, grantedDir)).resolves.toBe(true);
  f.controller.dispose();
});

it('cancel_sends_BATCH_CANCEL_before_cancelling_current_file', async () => {
  const f = fixture(true);
  const events: string[] = [];
  f.deps.send = msg => {
    events.push(`send:${msg.type}`);
    f.send(msg);
  };
  f.deps.file = {
    start: async () => {},
    cancel: async () => {
      events.push('file:cancel');
    },
    save: async () => '',
    requestResume: async () => {}
  };
  const controller = createBatchController(f.deps);
  await controller.offer([file()]);
  events.length = 0;

  await controller.cancel(false);
  expect(events).toEqual(['send:BATCH_CANCEL', 'file:cancel']);
  controller.dispose();
});

it('ignores out-of-batch DISK_BUSY and recovers sender stopped batch on BATCH_CONTINUE', async () => {
  const f = fixture(true);
  const start = vi.fn(async () => {});
  f.deps.file = {
    start,
    cancel: async () => {},
    save: async () => '',
    requestResume: async () => {}
  };
  const controller = createBatchController(f.deps);
  await controller.offer([file(), file()]);
  const batchId = controller.snapshot!.batchId;
  controller.onControl({ type: 'BATCH_ACCEPT', epoch, batchId });
  expect(start).toHaveBeenCalledTimes(1);

  // Unrelated batchId must not freeze current batch or set isPaused
  controller.onControl({ type: 'BATCH_STOP', epoch, batchId: randomUUID(), code: 'DISK_BUSY' });
  expect(controller.isPaused).toBe(false);
  expect(controller.snapshot?.stage).toBe('transferring');

  // Matching batchId DISK_BUSY stops sender, then BATCH_CONTINUE resumes it cleanly
  controller.onControl({ type: 'BATCH_STOP', epoch, batchId, index: 0, code: 'DISK_BUSY' });
  expect(controller.isPaused).toBe(true);
  expect(controller.snapshot?.stage).toBe('stopped');
  expect(controller.snapshot?.reason).toBe('DISK_BUSY');

  controller.onControl({ type: 'BATCH_CONTINUE', epoch, batchId, index: 0 });
  expect(controller.isPaused).toBe(false);
  expect(controller.snapshot?.stage).toBe('transferring');
  expect(controller.snapshot?.reason).toBeUndefined();
  expect(start).toHaveBeenCalledTimes(2);
  controller.dispose();
});

it('rejects incomplete, duplicate, or mismatched multipart offers cleanly', () => {
  const id1 = randomUUID();
  const e1 = { transferId: randomUUID(), name: 'a.bin', size: 3 };
  const e2 = { transferId: randomUUID(), name: 'b.bin', size: 4 };

  // Missing part before commit
  const f1 = fixture();
  const bMissing = randomUUID();
  const pMissing = f1.permit(bMissing);
  f1.controller.onPermit(pMissing);
  f1.controller.onControl({
    type: 'BATCH_OFFER_START',
    epoch,
    batchId: bMissing,
    permitId: pMissing.permitId,
    totalFiles: 2,
    totalBytes: 7,
    partsCount: 2
  });
  f1.controller.onControl({
    type: 'BATCH_OFFER_PART',
    epoch,
    batchId: bMissing,
    partIndex: 0,
    entries: [e1]
  });
  f1.controller.onControl({ type: 'BATCH_OFFER_COMMIT', epoch, batchId: bMissing });
  expect(f1.controller.snapshot).toBeNull();
  f1.controller.dispose();

  // Duplicate transferId across parts / wrong totalBytes
  const f2 = fixture();
  const bDup = randomUUID();
  const pDup = f2.permit(bDup);
  f2.controller.onPermit(pDup);
  f2.controller.onControl({
    type: 'BATCH_OFFER_START',
    epoch,
    batchId: bDup,
    permitId: pDup.permitId,
    totalFiles: 2,
    totalBytes: 6,
    partsCount: 2
  });
  f2.controller.onControl({
    type: 'BATCH_OFFER_PART',
    epoch,
    batchId: bDup,
    partIndex: 0,
    entries: [{ transferId: id1, name: 'a.bin', size: 3 }]
  });
  f2.controller.onControl({
    type: 'BATCH_OFFER_PART',
    epoch,
    batchId: bDup,
    partIndex: 1,
    entries: [{ transferId: id1, name: 'b.bin', size: 3 }]
  });
  f2.controller.onControl({ type: 'BATCH_OFFER_COMMIT', epoch, batchId: bDup });
  expect(f2.controller.snapshot).toBeNull();
  f2.controller.dispose();

  // Duplicate partIndex overwrites attempt invalidates assembly
  const f3 = fixture();
  const bDupPart = randomUUID();
  const pDupPart = f3.permit(bDupPart);
  f3.controller.onPermit(pDupPart);
  f3.controller.onControl({
    type: 'BATCH_OFFER_START',
    epoch,
    batchId: bDupPart,
    permitId: pDupPart.permitId,
    totalFiles: 2,
    totalBytes: 7,
    partsCount: 2
  });
  f3.controller.onControl({
    type: 'BATCH_OFFER_PART',
    epoch,
    batchId: bDupPart,
    partIndex: 0,
    entries: [e1]
  });
  f3.controller.onControl({
    type: 'BATCH_OFFER_PART',
    epoch,
    batchId: bDupPart,
    partIndex: 0,
    entries: [e2]
  });
  f3.controller.onControl({
    type: 'BATCH_OFFER_PART',
    epoch,
    batchId: bDupPart,
    partIndex: 1,
    entries: [e2]
  });
  f3.controller.onControl({ type: 'BATCH_OFFER_COMMIT', epoch, batchId: bDupPart });
  expect(f3.controller.snapshot).toBeNull();
  f3.controller.dispose();

  // Valid multipart assembly succeeds
  const f4 = fixture();
  const bValid = randomUUID();
  const pValid = f4.permit(bValid);
  f4.controller.onPermit(pValid);
  f4.controller.onControl({
    type: 'BATCH_OFFER_START',
    epoch,
    batchId: bValid,
    permitId: pValid.permitId,
    totalFiles: 2,
    totalBytes: 7,
    partsCount: 2
  });
  f4.controller.onControl({
    type: 'BATCH_OFFER_PART',
    epoch,
    batchId: bValid,
    partIndex: 0,
    entries: [e1]
  });
  f4.controller.onControl({
    type: 'BATCH_OFFER_PART',
    epoch,
    batchId: bValid,
    partIndex: 1,
    entries: [e2]
  });
  f4.controller.onControl({ type: 'BATCH_OFFER_COMMIT', epoch, batchId: bValid });
  expect(f4.controller.snapshot?.batchId).toBe(bValid);
  expect(f4.controller.snapshot?.entries).toHaveLength(2);
  f4.controller.dispose();
});

it('choosing_directory_survives_signaling_outage_and_accepts_once_authority_recovers', async () => {
  vi.useFakeTimers();
  const f = fixture();
  let online = true;
  f.deps.canAuthorize = () => online;
  let resolvePicker!: (dir: FileSystemDirectoryHandle | null) => void;
  f.chooseDirectory.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        resolvePicker = resolve;
      })
  );
  const id = f.offer();

  const accepting = f.controller.accept();
  expect(f.controller.snapshot?.stage).toBe('choosing-directory');

  // Simulate Android backgrounding dropping SignalR while directory picker is open for 15s
  online = false;
  f.controller.handleAuthorityChange();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.controller.snapshot?.stage).toBe('choosing-directory');

  // User finishes picking folder while SignalR is still reconnecting
  resolvePicker(folder);
  await Promise.resolve();
  expect(f.send).not.toHaveBeenCalledWith({ type: 'BATCH_ACCEPT', epoch, batchId: id });

  // SignalR finishes reconnecting 500ms later
  await vi.advanceTimersByTimeAsync(500);
  online = true;
  f.controller.handleAuthorityChange();
  await accepting;

  expect(f.send).toHaveBeenCalledWith({ type: 'BATCH_ACCEPT', epoch, batchId: id });
  expect(f.controller.snapshot?.stage).toBe('transferring');
  expect(f.controller.currentDirectory).toBe(folder);
  f.controller.dispose();
});

it('choosing_directory_fails_with_CONTROL_UNAVAILABLE_if_authority_never_recovers_after_picker', async () => {
  vi.useFakeTimers();
  const f = fixture();
  let online = true;
  f.deps.canAuthorize = () => online;
  let resolvePicker!: (dir: FileSystemDirectoryHandle | null) => void;
  f.chooseDirectory.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        resolvePicker = resolve;
      })
  );
  f.offer();

  const accepting = f.controller.accept();
  const caught = accepting.catch((err: unknown) => err);
  online = false;
  f.controller.handleAuthorityChange();
  await vi.advanceTimersByTimeAsync(15_000);

  resolvePicker(folder);
  await vi.advanceTimersByTimeAsync(BATCH_AUTHORITY_GRACE_MS);
  const error = await caught;
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe('CONTROL_UNAVAILABLE');
  expect(f.controller.snapshot).toMatchObject({
    stage: 'awaiting-consent',
    reason: 'CONTROL_UNAVAILABLE'
  });

  await vi.advanceTimersByTimeAsync(BATCH_AUTHORITY_GRACE_MS);
  expect(f.controller.snapshot).toMatchObject({ stage: 'rejected', reason: 'CONTROL_UNAVAILABLE' });
  f.controller.dispose();
});

it('awaiting_consent_waits_for_authority_grace_and_starts_delayed_BATCH_ACCEPT_on_recovery', async () => {
  vi.useFakeTimers();
  const f = fixture(true);
  let online = true;
  f.deps.canAuthorize = () => online;
  const start = vi.fn(async () => {});
  f.deps.file = {
    start,
    cancel: async () => {},
    save: async () => '',
    requestResume: async () => {}
  };
  await f.controller.offer([file()]);
  const { batchId, entries } = f.controller.snapshot!;

  online = false;
  f.controller.handleAuthorityChange();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.controller.snapshot?.stage).toBe('awaiting-consent');

  f.controller.onControl({ type: 'BATCH_ACCEPT', epoch, batchId });
  online = true;
  f.controller.handleAuthorityChange();

  expect(f.controller.snapshot?.stage).toBe('transferring');
  expect(start).toHaveBeenCalledExactlyOnceWith(expect.any(File), entries[0]!.transferId);
  f.controller.dispose();
});

it('awaiting_consent_rejects_after_authority_grace_expires_when_signaling_stays_offline', async () => {
  vi.useFakeTimers();
  const f = fixture(true);
  let online = true;
  f.deps.canAuthorize = () => online;
  await f.controller.offer([file()]);
  const { batchId } = f.controller.snapshot!;

  online = false;
  f.controller.handleAuthorityChange();
  await vi.advanceTimersByTimeAsync(BATCH_AUTHORITY_GRACE_MS - 1);
  expect(f.controller.snapshot?.stage).toBe('awaiting-consent');

  await vi.advanceTimersByTimeAsync(1);
  expect(f.controller.snapshot).toMatchObject({ stage: 'rejected', reason: 'CONTROL_UNAVAILABLE' });
  expect(f.send).toHaveBeenCalledWith({ type: 'BATCH_CANCEL', epoch, batchId });
  f.controller.dispose();
});

it('coalesces_repeated_transferring_progress_snapshots_within_200ms_and_flushes_stage_changes_immediately', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const f = fixture();
  const states: number[] = [];
  f.deps.onState = snapshot => {
    const cur = snapshot.entries[0]?.progress?.bytesReceived;
    if (cur !== undefined) states.push(cur);
  };
  const controller = createBatchController(f.deps);
  const batchId = randomUUID(),
    allowed = f.permit(batchId),
    transferId = randomUUID();
  controller.onPermit(allowed);
  controller.onControl({
    type: 'BATCH_OFFER',
    epoch,
    batchId,
    permitId: allowed.permitId,
    entries: [{ transferId, name: 'big.bin', size: 100 }]
  });
  await controller.accept();

  const tick = (bytesReceived: number, stage: TransferProgress['stage'] = 'transferring') =>
    controller.onFileProgress({
      transferId,
      stage,
      bytesQueued: bytesReceived,
      bytesReceived,
      durableOffset: bytesReceived,
      totalBytes: 100,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });

  // First transition queued -> transferring publishes immediately
  tick(1);
  expect(states).toEqual([1]);

  // Burst of 50 updates within 50ms must coalesce
  for (let i = 2; i <= 50; i++) {
    await vi.advanceTimersByTimeAsync(1);
    tick(i);
  }
  expect(states).toEqual([1]);

  // Pending flush fires once remaining cooldown elapses (49 + 150 = 199 -> still coalesced, +1 = 200 -> flushed)
  await vi.advanceTimersByTimeAsync(150);
  expect(states).toEqual([1]);
  await vi.advanceTimersByTimeAsync(1);
  expect(states).toEqual([1, 50]);

  // Another intermediate tick followed by immediate stage change (paused) flushes immediately and cancels pending timer
  await vi.advanceTimersByTimeAsync(10);
  tick(60);
  expect(states).toEqual([1, 50]);
  await vi.advanceTimersByTimeAsync(10);
  tick(70, 'paused');
  expect(states).toEqual([1, 50, 70]);

  await vi.advanceTimersByTimeAsync(300);
  expect(states).toEqual([1, 50, 70]);

  // Pending timer is cancelled cleanly on dispose
  tick(80, 'transferring');
  expect(states).toEqual([1, 50, 70, 80]);
  await vi.advanceTimersByTimeAsync(10);
  tick(85, 'transferring');
  expect(states).toEqual([1, 50, 70, 80]);
  controller.dispose();
  await vi.advanceTimersByTimeAsync(300);
  expect(states).toEqual([1, 50, 70, 80]);
});
