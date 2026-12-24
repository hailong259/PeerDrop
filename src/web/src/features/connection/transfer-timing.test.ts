import { describe, expect, it } from 'vitest';
import { createTransferMetrics } from '../transfer/transfer-metrics';
import type { TransferMetrics } from '../transfer/transfer-types';
import { readTransferTiming } from './transfer-timing';

const metrics = (overrides: Partial<TransferMetrics> = {}): TransferMetrics => ({
  ...createTransferMetrics(),
  ...overrides
});

describe('readTransferTiming', () => {
  it('returns null without metrics or before data flow starts', () => {
    expect(readTransferTiming(null, 5000)).toBeNull();
    expect(readTransferTiming(undefined, 5000)).toBeNull();
    expect(readTransferTiming(metrics(), 5000)).toBeNull();
  });

  it('computes throughput as transferred bytes over elapsed time while running', () => {
    const timing = readTransferTiming(
      metrics({ transferStartedAt: 1000, transferredBytes: 4_000_000 }),
      3000
    );
    expect(timing).toMatchObject({
      elapsedMs: 2000,
      transferredBytes: 4_000_000,
      bytesPerSecond: 2_000_000
    });
  });

  it('uses transferEndedAt instead of now once the transfer has ended', () => {
    const timing = readTransferTiming(
      metrics({ transferStartedAt: 1000, transferEndedAt: 2000, transferredBytes: 500_000 }),
      60_000
    );
    expect(timing?.elapsedMs).toBe(1000);
    expect(timing?.bytesPerSecond).toBe(500_000);
  });

  it('omits stages with no recorded time and keeps display order', () => {
    const timing = readTransferTiming(
      metrics({
        transferStartedAt: 0,
        commitMs: 30,
        sourceReadMs: 10,
        blockHashMs: 0,
        journalMs: 5,
        journalTransactions: 2
      }),
      100
    );
    expect(timing?.stages).toEqual([
      { key: 'sourceReadMs', ms: 10 },
      { key: 'commitMs', ms: 30 },
      { key: 'journalMs', ms: 5 }
    ]);
    expect(timing?.journalTransactions).toBe(2);
  });

  it('reports null throughput when no time has elapsed', () => {
    const timing = readTransferTiming(
      metrics({ transferStartedAt: 1000, transferredBytes: 1024 }),
      1000
    );
    expect(timing?.elapsedMs).toBe(0);
    expect(timing?.bytesPerSecond).toBeNull();
  });
});
