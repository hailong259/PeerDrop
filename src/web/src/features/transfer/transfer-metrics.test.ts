import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { TransferRecord } from '../storage/storage-types';
import { addCheckpointTimings, createTransferMetrics } from './transfer-metrics';
import type { TransferMetrics } from './transfer-types';
import {
  actorA,
  actorB,
  cleanupTransfers,
  file,
  fixture
} from '../../../tests/unit/transfer-fixture';

afterEach(() => cleanupTransfers());

const timingKeys = [
  'sourceReadMs',
  'blockHashMs',
  'sendWaitMs',
  'creditWaitMs',
  'commitMs',
  'storageHashMs',
  'storageWriteMs',
  'storageFlushMs',
  'journalMs',
  'journalTransactions',
  'transferredBytes'
] as const;

function expectFinishedTimings(metrics: TransferMetrics) {
  for (const key of timingKeys) expect(metrics[key]).toBeGreaterThanOrEqual(0);
  expect(metrics.transferStartedAt).not.toBeNull();
  expect(metrics.transferEndedAt).not.toBeNull();
  expect(metrics.transferStartedAt!).toBeLessThanOrEqual(metrics.transferEndedAt!);
}

it('records the sender as remote actor on a received transfer', async () => {
  const f = fixture();
  await f.sender.offer(file(1_048_576 + 5));
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  expect(f.target.record!.remoteActorId).toBe(actorA);
});

it('records timings on both peers after a verified transfer', async () => {
  const size = 2 * 1_048_576 + 7;
  const f = fixture();
  await f.sender.offer(file(size));
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('verified'));
  expectFinishedTimings(f.sender.metrics);
  expectFinishedTimings(f.receiver.metrics);
  expect(f.sender.metrics.transferredBytes).toBe(size);
  expect(f.receiver.metrics.transferredBytes).toBe(size);
  // The fixture storage reports no stage timings, so only receiver commit time accrues.
  expect(f.receiver.metrics.journalTransactions).toBe(0);
});

it('resets timings when the next transfer starts', async () => {
  const f = fixture();
  await f.sender.offer(file(1_048_576));
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  const firstEnd = f.sender.metrics.transferEndedAt!;
  f.sender.metrics.sourceReadMs = 1e9;
  f.sender.metrics.commitMs = 1e9;
  await f.sender.offer(file(10));
  expect(f.sender.metrics.sourceReadMs).toBeLessThan(1e9);
  expect(f.sender.metrics.commitMs).toBe(0);
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  expect(f.sender.metrics.transferredBytes).toBe(10);
  expect(f.sender.metrics.transferStartedAt!).toBeGreaterThanOrEqual(firstEnd);
});

it('sets the remote actor on a manually resumed record that lacks it', async () => {
  const bytes = new Uint8Array(1_048_576 + 17).fill(31);
  const id = '550e8400-e29b-41d4-a716-446655440000';
  const record: TransferRecord = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 1,
      transferId: id,
      size: bytes.length,
      fullFileSha256: createHash('sha256').update(bytes).digest('hex'),
      integrityBlockSize: 1_048_576,
      name: 'legacy.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 1_048_576, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: 0,
    locator: id + '.partial'
  };
  const f = fixture();
  f.target.seed(record, bytes.slice(0, 1_048_576));
  await f.receiver.requestResume(record);
  expect(f.target.record!.remoteActorId).toBe(actorA);
  await vi.waitFor(() => expect(f.resumeOffers).toHaveLength(1));
  await f.sender.resume(new File([bytes], 'legacy.bin', { lastModified: 1 }), f.resumeOffers[0]!);
  await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('verified'));
  // Only the bytes after the checkpoint count for the resumed session.
  expect(f.receiver.metrics.transferredBytes).toBe(17);
});

it('keeps a different existing remote actor on manual resume', async () => {
  const bytes = new Uint8Array(1_048_576 + 3).fill(9);
  const id = '550e8400-e29b-41d4-a716-446655440009';
  const other = actorB;
  const record: TransferRecord = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 1,
      transferId: id,
      size: bytes.length,
      fullFileSha256: createHash('sha256').update(bytes).digest('hex'),
      integrityBlockSize: 1_048_576,
      name: 'other.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: 1_048_576, nextBlockIndex: 1 },
    stage: 'paused',
    updatedAt: 0,
    locator: id + '.partial',
    remoteActorId: other
  };
  const f = fixture();
  f.target.seed(record, bytes.slice(0, 1_048_576));
  await f.receiver.requestResume(record);
  expect(f.target.record!.remoteActorId).toBe(other);
});

it('counts one journal transaction per group from checkpoint timings', () => {
  const metrics = createTransferMetrics();
  const timings = { hashMs: 1, writeMs: 2, flushMs: 3, journalMs: 4 };
  for (const journalGroupIndex of [0, 1, 2, 0, 0, 1])
    addCheckpointTimings(metrics, {
      durableOffset: 0,
      nextBlockIndex: 0,
      timings: { ...timings, journalGroupIndex }
    });
  addCheckpointTimings(metrics, { durableOffset: 0, nextBlockIndex: 0 });
  expect(metrics.journalTransactions).toBe(3);
  expect(metrics.storageHashMs).toBe(6);
  expect(metrics.storageWriteMs).toBe(12);
  expect(metrics.storageFlushMs).toBe(18);
  expect(metrics.journalMs).toBe(24);
});
