import { afterEach, it, expect, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { validateResumeSource, validateResumeCheckpoint, sameManifest } from './resume';
import { computeFastFingerprint } from './fingerprint';
import { hashBlobInChunks } from './hash-core';
import type { FileManifest, ResumeAvailableEntry } from './protocol-types';
import type { TransferRecord } from '../storage/storage-types';
import {
  fixture,
  file,
  cleanupTransfers,
  sessionId,
  epoch
} from '../../../tests/unit/transfer-fixture';
afterEach(() => {
  cleanupTransfers();
  vi.clearAllTimers();
  vi.useRealTimers();
});
const id = '550e8400-e29b-41d4-a716-446655440000';
const bytes = new Uint8Array(1048576 + 17).fill(31);
const record: TransferRecord = {
  schemaVersion: 1,
  manifest: {
    protocolVersion: 1,
    transferId: id,
    size: bytes.length,
    fullFileSha256: createHash('sha256').update(bytes).digest('hex'),
    integrityBlockSize: 1048576,
    name: 'original.bin',
    mimeType: '',
    lastModified: 1
  },
  checkpoint: { durableOffset: 1048576, nextBlockIndex: 1 },
  stage: 'paused',
  updatedAt: 0,
  locator: id + '.partial'
};
it('same_name_and_size_but_different_source_is_rejected', async () => {
  const changed = new File([new Uint8Array(bytes.length).fill(47)], record.manifest.name, {
    lastModified: 1
  });
  await expect(
    validateResumeSource(changed, record, new AbortController().signal, () => {}, hashBlobInChunks)
  ).rejects.toMatchObject({ code: 'SOURCE_MISMATCH' });
});
it('matching_full_source_hash_accepts_changed_display_metadata', async () => {
  const file = new File([bytes], 'renamed.bin', { lastModified: 999 });
  await expect(
    validateResumeSource(file, record, new AbortController().signal, () => {}, hashBlobInChunks)
  ).resolves.toBeUndefined();
});
it('size_mismatch_is_rejected_before_reading_source', async () => {
  const hash = vi.fn();
  await expect(
    validateResumeSource(
      new File(['x'], 'original.bin'),
      record,
      new AbortController().signal,
      () => {},
      hash
    )
  ).rejects.toMatchObject({ code: 'SOURCE_MISMATCH' });
  expect(hash).not.toHaveBeenCalled();
});
it('validates_resume_source_in_milliseconds_using_fast_fingerprint', async () => {
  const testFile = new File([bytes], 'fast.bin', { lastModified: 1 });
  const fp = await computeFastFingerprint(
    testFile,
    testFile.name,
    testFile.size,
    testFile.lastModified
  );
  const slowHash = vi.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 100));
    return 'slow-hash';
  });
  const fastRecord: TransferRecord = {
    ...record,
    manifest: {
      protocolVersion: 2,
      transferId: id,
      name: testFile.name,
      size: testFile.size,
      fastFingerprint: fp,
      integrityBlockSize: 1048576,
      mimeType: '',
      lastModified: 1
    }
  };
  const start = performance.now();
  await expect(
    validateResumeSource(testFile, fastRecord, new AbortController().signal, () => {}, slowHash)
  ).resolves.toBeUndefined();
  const elapsed = performance.now() - start;
  expect(elapsed).toBeLessThan(1000);
  expect(slowHash).not.toHaveBeenCalled();
});
it('rejects_resume_source_with_mismatched_fast_fingerprint_immediately', async () => {
  const testFile = new File([bytes], 'fast.bin', { lastModified: 1 });
  const fp = await computeFastFingerprint(
    testFile,
    testFile.name,
    testFile.size,
    testFile.lastModified
  );
  const fastRecord: TransferRecord = {
    ...record,
    manifest: {
      protocolVersion: 2,
      transferId: id,
      name: testFile.name,
      size: testFile.size,
      fastFingerprint: fp,
      integrityBlockSize: 1048576,
      mimeType: '',
      lastModified: 1
    }
  };
  const changedBytes = new Uint8Array(bytes);
  changedBytes[0] = (changedBytes[0] ?? 0) ^ 1;
  const changedFile = new File([changedBytes], testFile.name, { lastModified: 1 });
  await expect(
    validateResumeSource(changedFile, fastRecord, new AbortController().signal, () => {})
  ).rejects.toMatchObject({ code: 'SOURCE_MISMATCH' });
});
it('same_manifest_compares_fast_fingerprint_instead_of_full_file_sha_for_protocol_v2', () => {
  const m1: FileManifest = {
    protocolVersion: 2,
    transferId: id,
    size: bytes.length,
    fastFingerprint: 'f'.repeat(64),
    integrityBlockSize: 1048576,
    name: 'file.bin',
    mimeType: '',
    lastModified: 1
  };
  const m2: FileManifest = {
    ...m1,
    fullFileSha256: 'a'.repeat(64)
  };
  expect(sameManifest(m1, m2)).toBe(true);
  const m3: FileManifest = {
    ...m1,
    fastFingerprint: 'e'.repeat(64)
  };
  expect(sameManifest(m1, m3)).toBe(false);
});
it('resume_rejects_unaligned_unsafe_or_inconsistent_checkpoint', () => {
  expect(() => validateResumeCheckpoint(record)).not.toThrow();
  for (const checkpoint of [
    { durableOffset: 3, nextBlockIndex: 1 },
    { durableOffset: Number.MAX_SAFE_INTEGER + 1, nextBlockIndex: 1 },
    { durableOffset: 1048576, nextBlockIndex: 2 }
  ])
    expect(() => validateResumeCheckpoint({ ...record, checkpoint })).toThrow('CHECKPOINT_INVALID');
});
it('resumes_only_reverified_contiguous_prefix', async () => {
  const f = fixture();
  f.target.seed(record, bytes.slice(0, 1048576));
  await f.receiver.requestResume(record);
  await vi.waitFor(() => expect(f.resumeOffers).toHaveLength(1));
  await f.sender.resume(new File([bytes], 'renamed.bin', { lastModified: 99 }), f.resumeOffers[0]!);
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  expect(f.target.record!.checkpoint.durableOffset).toBe(bytes.length);
  expect(f.sender.metrics.binaryFramesSent).toBe(1);
});
it('resumes_v2_transfer_with_fast_fingerprint_and_background_hash', async () => {
  const f = fixture();
  const testFile = new File([bytes], 'v2-resume.bin', { lastModified: 1 });
  const fp = await computeFastFingerprint(
    testFile,
    testFile.name,
    testFile.size,
    testFile.lastModified
  );
  const v2Record: TransferRecord = {
    ...record,
    manifest: {
      protocolVersion: 2,
      transferId: id,
      size: bytes.length,
      fastFingerprint: fp,
      integrityBlockSize: 1048576,
      name: testFile.name,
      mimeType: '',
      lastModified: 1
    }
  };
  f.target.seed(v2Record, bytes.slice(0, 1048576));
  await f.receiver.requestResume(v2Record);
  await vi.waitFor(() => expect(f.resumeOffers).toHaveLength(1));
  await f.sender.resume(testFile, f.resumeOffers[0]!);
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  expect(f.target.record!.checkpoint.durableOffset).toBe(bytes.length);
  expect(f.target.record!.manifest.fullFileSha256).toBe(
    createHash('sha256').update(bytes).digest('hex')
  );
});
it('recovery_resets_uncommitted_progress', async () => {
  const f = fixture();
  f.target.seed(record, bytes.slice(0, 1048576));
  const stale = { ...record, checkpoint: { durableOffset: bytes.length, nextBlockIndex: 2 } };
  await f.receiver.requestResume(stale);
  expect(f.receiver.progress?.durableOffset).toBe(1048576);
  expect(f.receiver.progress?.bytesReceived).toBe(1048576);
  expect(f.receiver.progress?.bytesQueued).toBe(1048576);
});
it('new_epoch_discards_old_acks_during_resume', async () => {
  const nextEpoch = '660e8400-e29b-41d4-a716-446655440005';
  const f = fixture({ epoch: nextEpoch });
  f.target.seed(record, bytes.slice(0, 1048576));
  await f.receiver.requestResume(record);
  await vi.waitFor(() => expect(f.resumeOffers).toHaveLength(1));
  f.b.send(
    JSON.stringify({
      type: 'CHECKPOINT_ACK',
      epoch,
      transferId: id,
      durableOffset: bytes.length,
      creditBytes: 4194304
    })
  );
  await Promise.resolve();
  expect(f.sender.progress?.durableOffset).toBe(1048576);
  await f.sender.resume(new File([bytes], 'original.bin'), f.resumeOffers[0]!);
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
});
it('session_expired_does_not_close_approved_live_file', async () => {
  const f = fixture();
  let release!: () => void;
  f.target.hold(new Promise<void>(resolve => (release = resolve)));
  await f.sender.offer(file(12 * 1048576));
  await vi.waitFor(() => expect(f.sender.metrics.maxOutstandingBytes).toBe(8 * 1048576), {
    timeout: 5000
  });
  f.sender.handleControlEvent({ type: 'session-expired', sessionId });
  f.receiver.handleControlEvent({ type: 'credential-invalidated', sessionId });
  expect(f.a.readyState).toBe('open');
  expect(f.b.readyState).toBe('open');
  release();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'), { timeout: 5000 });
  await expect(f.sender.offer(file(0))).rejects.toThrow('CONTROL_UNAVAILABLE');
  expect(f.authorizations).toBe(1);
}, 15000);
it('local_cancel_closes_channel_even_when_api_is_down', async () => {
  const f = fixture({ autoAccept: false });
  await f.sender.offer(file(1048576));
  f.goOffline();
  await f.sender.cancel(true);
  expect(f.a.readyState).toBe('closed');
  expect(f.sender.progress?.stage).toBe('cancelled');
});
it('explicit_user_close_cancels_current_file_but_unrelated_session_does_not', async () => {
  const f = fixture({ autoAccept: false });
  await f.sender.offer(file(1048576));
  f.sender.handleControlEvent({ type: 'user-closed', sessionId: id });
  expect(f.a.readyState).toBe('open');
  f.sender.handleControlEvent({ type: 'user-closed', sessionId });
  expect(f.a.readyState).toBe('closed');
  expect(f.sender.progress?.stage).toBe('cancelled');
});
it.each([true, false])(
  'cancel_during_storage_creation_releases_lease_and_honors_keep_%s',
  async keep => {
    const f = fixture();
    let release!: () => void,
      entered = false,
      completed = false;
    const gate = new Promise<void>(resolve => (release = resolve)),
      create = f.target.api.create;
    const close = vi.fn(f.target.api.close);
    f.target.api.close = close;
    f.target.api.create = async manifest => {
      entered = true;
      await gate;
      const record = await create(manifest);
      completed = true;
      return record;
    };
    await f.sender.offer(file(1048576));
    await vi.waitFor(() => expect(entered).toBe(true));
    await f.receiver.cancel(keep);
    expect(f.b.readyState).toBe('closed');
    release();
    await vi.waitFor(() => expect(completed).toBe(true));
    await vi.waitFor(() => {
      if (keep) {
        expect(close).toHaveBeenCalled();
        expect(f.target.record?.stage).toBe('cancelled');
      } else expect(f.target.record).toBeNull();
    });
  }
);
it('cancel_during_recovery_releases_late_lease_and_discards_when_requested', async () => {
  const f = fixture();
  f.target.seed(record, bytes.slice(0, 1048576));
  let release!: () => void,
    entered = false;
  const gate = new Promise<void>(resolve => (release = resolve)),
    recover = f.target.api.recover;
  f.target.api.recover = async id => {
    entered = true;
    await gate;
    return recover(id);
  };
  const pending = f.receiver.requestResume(record).catch(error => (error as Error).message);
  await vi.waitFor(() => expect(entered).toBe(true));
  await f.receiver.cancel(false);
  release();
  await pending;
  expect(f.target.record).toBeNull();
});
it('closing_session_after_verification_retains_verified_partial', async () => {
  const f = fixture();
  await f.sender.offer(file(1048576));
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  f.receiver.handleControlEvent({ type: 'user-closed', sessionId });
  await Promise.resolve();
  expect(f.b.readyState).toBe('closed');
  expect(f.target.record?.stage).toBe('verified');
  expect(f.receiver.progress?.stage).toBe('verified');
});
it('delivers_RESUME_AVAILABLE_summary_over_ready_protocol_channel', async () => {
  const received: ResumeAvailableEntry[][] = [];
  const f = fixture({ onResumeAvailable: files => received.push(files) });
  await f.sender.waitForProtocol();
  f.sender.sendResumeAvailable([]);
  expect(f.a.controls.some(c => c.includes('RESUME_AVAILABLE'))).toBe(false);
  f.sender.sendResumeAvailable([
    { transferId: id, name: 'demo.mp4', size: 2048, durableOffset: 1024 }
  ]);
  await vi.waitFor(() => expect(received).toHaveLength(1));
  expect(received[0]).toEqual([
    { transferId: id, name: 'demo.mp4', size: 2048, durableOffset: 1024 }
  ]);
});
it('sendResumeAvailable_truncates_to_16_entries_and_respects_byte_budget', async () => {
  const received: ResumeAvailableEntry[][] = [];
  const f = fixture({ onResumeAvailable: files => received.push(files) });
  await f.sender.waitForProtocol();
  const many = Array.from({ length: 20 }, (_, i) => ({
    transferId: randomUUID(),
    name: `f-${i}.bin`,
    size: 1024,
    durableOffset: 512
  }));
  f.sender.sendResumeAvailable(many);
  await vi.waitFor(() => expect(received).toHaveLength(1));
  expect(received[0]).toHaveLength(16);
  expect(received[0]).toEqual(many.slice(0, 16));

  const constrainedReceived: ResumeAvailableEntry[][] = [];
  const constrained = fixture({
    maxMessageBytes: 400,
    onResumeAvailable: files => constrainedReceived.push(files)
  });
  await constrained.sender.waitForProtocol();
  const longEntries = Array.from({ length: 5 }, () => ({
    transferId: randomUUID(),
    name: 'a'.repeat(120),
    size: 1024,
    durableOffset: 0
  }));
  constrained.sender.sendResumeAvailable(longEntries);
  await vi.waitFor(() => expect(constrainedReceived).toHaveLength(1));
  expect(constrainedReceived[0]!.length).toBeGreaterThanOrEqual(1);
  expect(constrainedReceived[0]!.length).toBeLessThan(5);

  const oversizedOnly = [
    { transferId: randomUUID(), name: 'b'.repeat(350), size: 1024, durableOffset: 0 }
  ];
  expect(() => constrained.sender.sendResumeAvailable(oversizedOnly)).not.toThrow();
  expect(constrained.a.controls.filter(c => c.includes('RESUME_AVAILABLE'))).toHaveLength(1);
});
it('sendResumeAvailable_is_safe_noop_when_pre_protocol_closed_or_disposed', async () => {
  const pre = fixture({ noProtocol: true });
  expect(() =>
    pre.sender.sendResumeAvailable([{ transferId: id, name: 'a.bin', size: 100, durableOffset: 0 }])
  ).not.toThrow();
  expect(pre.a.controls.some(c => c.includes('RESUME_AVAILABLE'))).toBe(false);

  const closed = fixture();
  await closed.sender.waitForProtocol();
  closed.a.close();
  expect(() =>
    closed.sender.sendResumeAvailable([
      { transferId: id, name: 'a.bin', size: 100, durableOffset: 0 }
    ])
  ).not.toThrow();
  expect(closed.a.controls.some(c => c.includes('RESUME_AVAILABLE'))).toBe(false);

  const disposed = fixture();
  await disposed.sender.waitForProtocol();
  disposed.sender.dispose();
  expect(() =>
    disposed.sender.sendResumeAvailable([
      { transferId: id, name: 'a.bin', size: 100, durableOffset: 0 }
    ])
  ).not.toThrow();
  expect(disposed.a.controls.some(c => c.includes('RESUME_AVAILABLE'))).toBe(false);
});
it('missing_partial_during_requestResume_before_handshake_does_not_close_channel_or_report_protocol_unsupported', async () => {
  const unavailable: string[] = [];
  const f = fixture({
    noProtocol: true,
    onProtocolUnavailable: code => unavailable.push(code)
  });
  f.target.api.recover = async () => {
    throw new Error('PARTIAL_NOT_FOUND');
  };

  await expect(f.receiver.requestResume(record)).rejects.toThrow('PARTIAL_NOT_FOUND');
  expect(f.receiver.progress?.stage).toBe('failed');
  expect(f.b.readyState).toBe('open');
  expect(unavailable).toEqual([]);
});
it('local_cancel_before_handshake_does_not_report_protocol_unsupported', async () => {
  const unavailable: string[] = [];
  const f = fixture({
    noProtocol: true,
    onProtocolUnavailable: code => unavailable.push(code)
  });
  f.target.seed(record, bytes.slice(0, 1048576));
  const pending = f.receiver.requestResume(record).catch(error => (error as Error).message);
  await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('recovering'));
  await f.receiver.cancel(true);
  await pending;
  expect(f.b.readyState).toBe('closed');
  expect(unavailable).toEqual([]);
});
