import { describe, expect, it } from 'vitest';
import type { BatchSnapshot } from './batch-types';
import {
  calculateBatchEtaSeconds,
  calculateBatchProgress,
  formatFolderName,
  getBatchItemLabel,
  getBatchStageLabel
} from './batch-ui-helpers';

describe('batch-ui-helpers', () => {
  it('formatFolderName formats root drives or empty names gracefully', () => {
    expect(formatFolderName('\\')).toBe('Drive root (\\)');
    expect(formatFolderName('/')).toBe('Drive root (\\)');
    expect(formatFolderName('\\', 'vi')).toBe('Thư mục gốc ổ đĩa (\\)');
    expect(formatFolderName('')).toBe('');
    expect(formatFolderName(undefined)).toBe('');
    expect(formatFolderName('Downloads')).toBe('Downloads');
    expect(formatFolderName('Browser storage (OPFS)')).toBe('Browser storage (OPFS)');
  });

  it('getBatchStageLabel uses English default labels and supports Vietnamese', () => {
    expect(getBatchStageLabel('authorizing', true)).toBe('Preparing files...');
    expect(getBatchStageLabel('authorizing', false)).toBe('Preparing to receive...');
    expect(getBatchStageLabel('awaiting-consent', true)).toBe('Waiting for peer confirmation...');
    expect(getBatchStageLabel('awaiting-consent', false)).toBe('Waiting for save folder...');
    expect(getBatchStageLabel('choosing-directory', true)).toBe('Waiting for peer confirmation...');
    expect(getBatchStageLabel('choosing-directory', false)).toBe('Choosing save folder...');
    expect(getBatchStageLabel('transferring', true)).toBe('Sending');
    expect(getBatchStageLabel('transferring', false)).toBe('Receiving');
    expect(getBatchStageLabel('stopped', true)).toBe('Paused');
    expect(getBatchStageLabel('stopped', false)).toBe('Paused');
    expect(getBatchStageLabel('done', true)).toBe('All files sent');
    expect(getBatchStageLabel('done', false)).toBe('All files received');
    expect(getBatchStageLabel('cancelled', true)).toBe('Cancelled');
    expect(getBatchStageLabel('cancelled', false)).toBe('Cancelled');
    expect(getBatchStageLabel('rejected', true)).toBe('Transfer ended');
    expect(getBatchStageLabel('rejected', false)).toBe('Transfer ended');
    expect(getBatchStageLabel('done', false, 'vi')).toBe('Đã nhận xong toàn bộ');
  });

  it('getBatchItemLabel returns sender-specific and receiver-specific labels', () => {
    expect(getBatchItemLabel('queued', true)).toBe('Queued');
    expect(getBatchItemLabel('queued', false)).toBe('Queued');
    expect(getBatchItemLabel('transferring', true)).toBe('Sending');
    expect(getBatchItemLabel('transferring', false)).toBe('Receiving');
    expect(getBatchItemLabel('verified', true)).toBe('Sent');
    expect(getBatchItemLabel('verified', false)).toBe('Finalizing...');
    expect(getBatchItemLabel('saving', true)).toBe('Sent');
    expect(getBatchItemLabel('saving', false)).toBe('Saving...');
    expect(getBatchItemLabel('saved', true)).toBe('Sent');
    expect(getBatchItemLabel('saved', false)).toBe('Saved');
    expect(getBatchItemLabel('failed', true)).toBe('Interrupted');
    expect(getBatchItemLabel('failed', false)).toBe('Interrupted');
  });

  it('calculateBatchEtaSeconds computes overall batch ETA and handles invalid inputs', () => {
    expect(calculateBatchEtaSeconds(100, 1000, 100)).toBe(9);
    expect(calculateBatchEtaSeconds(1000, 1000, 100)).toBe(0);
    expect(calculateBatchEtaSeconds(1200, 1000, 100)).toBe(0);
    expect(calculateBatchEtaSeconds(100, 1000, 0)).toBeNull();
    expect(calculateBatchEtaSeconds(100, 1000, null)).toBeNull();
    expect(calculateBatchEtaSeconds(100, 1000, -1)).toBeNull();
    expect(calculateBatchEtaSeconds(100, 1000, Number.NaN)).toBeNull();
    expect(calculateBatchEtaSeconds(100, 1000, Number.POSITIVE_INFINITY)).toBeNull();
    expect(calculateBatchEtaSeconds(-1, 1000, 100)).toBeNull();
    expect(calculateBatchEtaSeconds(100, -1, 100)).toBeNull();
    expect(calculateBatchEtaSeconds(Number.NaN, 1000, 100)).toBeNull();
    expect(calculateBatchEtaSeconds(100, Number.POSITIVE_INFINITY, 100)).toBeNull();
  });

  it('calculateBatchProgress returns 0% for empty or null snapshot', () => {
    expect(calculateBatchProgress(null)).toEqual({
      completedBytes: 0,
      totalBytes: 0,
      percent: 0
    });
  });

  it('calculateBatchProgress returns 100% when stage is done', () => {
    const snapshot: BatchSnapshot = {
      batchId: 'batch-1',
      direction: 'send',
      stage: 'done',
      currentIndex: 2,
      entries: [
        { transferId: 't1', name: 'f1.txt', size: 1000, stage: 'saved' },
        { transferId: 't2', name: 'f2.txt', size: 2000, stage: 'saved' }
      ]
    };
    expect(calculateBatchProgress(snapshot)).toEqual({
      completedBytes: 3000,
      totalBytes: 3000,
      percent: 100
    });
  });

  it('calculateBatchProgress calculates active item progress accurately during transfer', () => {
    const snapshot: BatchSnapshot = {
      batchId: 'batch-1',
      direction: 'send',
      stage: 'transferring',
      currentIndex: 1,
      entries: [
        { transferId: 't1', name: 'f1.txt', size: 1000, stage: 'saved' },
        {
          transferId: 't2',
          name: 'f2.txt',
          size: 2000,
          stage: 'transferring',
          progress: {
            transferId: 't2',
            bytesQueued: 1000,
            bytesReceived: 1000,
            durableOffset: 1000,
            totalBytes: 2000,
            stage: 'transferring',
            bytesPerSecond: 500,
            etaSeconds: 2,
            updatedAt: Date.now()
          }
        },
        { transferId: 't3', name: 'f3.txt', size: 1000, stage: 'queued' }
      ]
    };
    const result = calculateBatchProgress(snapshot);
    expect(result.completedBytes).toBe(2000);
    expect(result.totalBytes).toBe(4000);
    expect(result.percent).toBe(50);
  });

  it('calculateBatchProgress handles empty done snapshot, NaN entry sizes, verified/saving items, and stopped partial progress', () => {
    expect(
      calculateBatchProgress({
        batchId: 'empty-done',
        direction: 'receive',
        stage: 'done',
        currentIndex: 0,
        entries: []
      })
    ).toEqual({ completedBytes: 0, totalBytes: 0, percent: 100 });

    const nanBatch: BatchSnapshot = {
      batchId: 'nan-batch',
      direction: 'send',
      stage: 'transferring',
      currentIndex: 0,
      entries: [
        { transferId: 't1', name: 'a.bin', size: 1000, stage: 'saved' },
        { transferId: 't2', name: 'bad.bin', size: Number.NaN, stage: 'queued' },
        { transferId: 't3', name: 'c.bin', size: 1000, stage: 'queued' }
      ]
    };
    expect(calculateBatchProgress(nanBatch)).toEqual({
      completedBytes: 1000,
      totalBytes: 2000,
      percent: 50
    });

    const savingBatch: BatchSnapshot = {
      batchId: 'saving-batch',
      direction: 'receive',
      stage: 'transferring',
      currentIndex: 1,
      entries: [
        { transferId: 't1', name: 'a.bin', size: 1000, stage: 'saved' },
        { transferId: 't2', name: 'b.bin', size: 1000, stage: 'saving' }
      ]
    };
    expect(calculateBatchProgress(savingBatch)).toEqual({
      completedBytes: 2000,
      totalBytes: 2000,
      percent: 100
    });

    const stoppedBatch: BatchSnapshot = {
      batchId: 'stopped-batch',
      direction: 'receive',
      stage: 'stopped',
      currentIndex: 1,
      entries: [
        { transferId: 't1', name: 'a.bin', size: 1000, stage: 'saved' },
        {
          transferId: 't2',
          name: 'b.bin',
          size: 1000,
          stage: 'failed',
          progress: {
            transferId: 't2',
            stage: 'failed',
            bytesQueued: 500,
            bytesReceived: 500,
            durableOffset: 500,
            totalBytes: 1000,
            bytesPerSecond: null,
            etaSeconds: null,
            updatedAt: 1
          }
        }
      ]
    };
    expect(calculateBatchProgress(stoppedBatch)).toEqual({
      completedBytes: 1500,
      totalBytes: 2000,
      percent: 75
    });
  });
});
