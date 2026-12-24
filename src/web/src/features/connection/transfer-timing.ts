import type { TransferMetrics } from '../transfer/transfer-types';

/** Accumulated stage fields shown in the diagnostics panel, in display order. */
export const timingStages = [
  'sourceReadMs',
  'blockHashMs',
  'sendWaitMs',
  'creditWaitMs',
  'commitMs',
  'storageHashMs',
  'storageWriteMs',
  'storageFlushMs',
  'journalMs'
] as const;

export type TimingStage = (typeof timingStages)[number];

export interface TransferTiming {
  elapsedMs: number;
  transferredBytes: number;
  /** Bytes per second, or null when no measurable time has passed. */
  bytesPerSecond: number | null;
  /** Only stages with recorded time, so the sender and receiver each see their own side. */
  stages: { key: TimingStage; ms: number }[];
  journalTransactions: number;
}

const finite = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * Snapshot of the local transfer timings for display. Returns null before data flow starts.
 * The result is never part of the diagnostics export.
 */
export function readTransferTiming(
  metrics: TransferMetrics | null | undefined,
  now: number
): TransferTiming | null {
  if (!metrics || metrics.transferStartedAt === null) return null;
  const end = metrics.transferEndedAt ?? now;
  const elapsedMs = finite(end - metrics.transferStartedAt);
  const transferredBytes = finite(metrics.transferredBytes);
  return {
    elapsedMs,
    transferredBytes,
    bytesPerSecond: elapsedMs > 0 ? (transferredBytes * 1000) / elapsedMs : null,
    stages: timingStages
      .map(key => ({ key, ms: finite(metrics[key]) }))
      .filter(stage => stage.ms > 0),
    journalTransactions: finite(metrics.journalTransactions)
  };
}
