import type { Checkpoint } from '../storage/storage-types';
import { isTerminalStage, type Active, type TransferMetrics } from './transfer-types';

/** Fields that describe the current or last transfer. Reset when a new transfer starts. */
type TimingMetrics = Pick<
  TransferMetrics,
  | 'sourceReadMs'
  | 'blockHashMs'
  | 'sendWaitMs'
  | 'creditWaitMs'
  | 'commitMs'
  | 'storageHashMs'
  | 'storageWriteMs'
  | 'storageFlushMs'
  | 'journalMs'
  | 'journalTransactions'
  | 'transferredBytes'
  | 'transferStartedAt'
  | 'transferEndedAt'
>;

const timingDefaults = (): TimingMetrics => ({
  sourceReadMs: 0,
  blockHashMs: 0,
  sendWaitMs: 0,
  creditWaitMs: 0,
  commitMs: 0,
  storageHashMs: 0,
  storageWriteMs: 0,
  storageFlushMs: 0,
  journalMs: 0,
  journalTransactions: 0,
  transferredBytes: 0,
  transferStartedAt: null,
  transferEndedAt: null
});

export function createTransferMetrics(): TransferMetrics {
  return {
    engineBufferBytes: 0,
    maxEngineBufferBytes: 0,
    outstandingBytes: 0,
    maxOutstandingBytes: 0,
    bufferWaits: 0,
    binaryFramesSent: 0,
    maxHashBufferBytes: 0,
    maxStorageBufferBytes: 0,
    ...timingDefaults()
  };
}

/** Clears the per-transfer timing fields. Buffer and frame counters keep their lifetime meaning. */
export function resetTimingMetrics(metrics: TransferMetrics) {
  Object.assign(metrics, timingDefaults());
}

/** Milliseconds since `start`, never negative. */
export const elapsedMs = (start: number) => Math.max(0, performance.now() - start);

/** Starts the transfer clock when data flow is granted (FILE_ACCEPT sent or received). */
export function markTransferStarted(metrics: TransferMetrics, a: Active) {
  a.metricsStartOffset = a.mode === 'send' ? a.queued : a.received;
  metrics.transferredBytes = 0;
  metrics.transferStartedAt = performance.now();
  metrics.transferEndedAt = null;
}

/** Updates byte count and stops the clock once the transfer reaches a terminal stage. */
export function updateTransferMetrics(metrics: TransferMetrics, a: Active) {
  if (a.metricsStartOffset === undefined || metrics.transferStartedAt === null) return;
  const bytes = a.mode === 'send' ? a.queued : a.received;
  metrics.transferredBytes = Math.max(0, bytes - a.metricsStartOffset);
  if (metrics.transferEndedAt === null && isTerminalStage(a.stage))
    metrics.transferEndedAt = Math.max(metrics.transferStartedAt, performance.now());
}

/**
 * Adds storage stage timings from one checkpoint. A journal transaction is counted on the
 * checkpoint at position 0 of its group. Storage without timings adds nothing.
 */
export function addCheckpointTimings(metrics: TransferMetrics, checkpoint: Checkpoint) {
  const timings = checkpoint.timings;
  if (!timings) return;
  metrics.storageHashMs += Math.max(0, timings.hashMs);
  metrics.storageWriteMs += Math.max(0, timings.writeMs);
  metrics.storageFlushMs += Math.max(0, timings.flushMs);
  metrics.journalMs += Math.max(0, timings.journalMs);
  if ((timings.journalGroupIndex ?? 0) === 0) metrics.journalTransactions++;
}
