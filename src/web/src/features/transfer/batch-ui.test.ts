import { describe, it, expect } from 'vitest';
import { calculateBatchProgress, calculateBatchEtaSeconds, getBatchStageLabel, getBatchItemLabel, formatFolderName } from './batch-ui-helpers';
import type { BatchSnapshot } from './batch-types';

describe('batch-ui-helpers', () => {
  it('formatFolderName formats root drives or empty names gracefully', () => {
    expect(formatFolderName('\\')).toBe('Thư mục gốc ổ đĩa (\\)');
    expect(formatFolderName('/')).toBe('Thư mục gốc ổ đĩa (\\)');
    expect(formatFolderName('')).toBe('');
    expect(formatFolderName(undefined)).toBe('');
    expect(formatFolderName('Downloads')).toBe('Downloads');
    expect(formatFolderName('Bộ nhớ thiết bị (OPFS)')).toBe('Bộ nhớ thiết bị (OPFS)');
  });
  it('getBatchStageLabel uses plain consumer Vietnamese labels', () => {
    expect(getBatchStageLabel('authorizing', true)).toBe('Đang chuẩn bị file...');
    expect(getBatchStageLabel('authorizing', false)).toBe('Đang chuẩn bị nhận...');
    expect(getBatchStageLabel('awaiting-consent', true)).toBe('Đang chờ máy kia xác nhận...');
    expect(getBatchStageLabel('awaiting-consent', false)).toBe('Đang chờ chọn nơi lưu...');
    expect(getBatchStageLabel('choosing-directory', true)).toBe('Đang chờ máy kia xác nhận...');
    expect(getBatchStageLabel('choosing-directory', false)).toBe('Đang chọn nơi lưu...');
    expect(getBatchStageLabel('transferring', true)).toBe('Đang gửi');
    expect(getBatchStageLabel('transferring', false)).toBe('Đang nhận');
    expect(getBatchStageLabel('stopped', true)).toBe('Đang tạm dừng');
    expect(getBatchStageLabel('stopped', false)).toBe('Đang tạm dừng');
    expect(getBatchStageLabel('done', true)).toBe('Đã gửi xong toàn bộ');
    expect(getBatchStageLabel('done', false)).toBe('Đã nhận xong toàn bộ');
    expect(getBatchStageLabel('cancelled', true)).toBe('Đã hủy');
    expect(getBatchStageLabel('cancelled', false)).toBe('Đã hủy');
    expect(getBatchStageLabel('rejected', true)).toBe('Lượt truyền đã kết thúc');
    expect(getBatchStageLabel('rejected', false)).toBe('Lượt truyền đã kết thúc');
  });

  it('getBatchItemLabel returns sender-specific and receiver-specific labels', () => {
    expect(getBatchItemLabel('queued', true)).toBe('Đang chờ');
    expect(getBatchItemLabel('queued', false)).toBe('Đang chờ');
    expect(getBatchItemLabel('transferring', true)).toBe('Đang gửi');
    expect(getBatchItemLabel('transferring', false)).toBe('Đang nhận');
    expect(getBatchItemLabel('verified', true)).toBe('Đã gửi');
    expect(getBatchItemLabel('verified', false)).toBe('Đang hoàn tất...');
    expect(getBatchItemLabel('saving', true)).toBe('Đã gửi');
    expect(getBatchItemLabel('saving', false)).toBe('Đang lưu...');
    expect(getBatchItemLabel('saved', true)).toBe('Đã gửi');
    expect(getBatchItemLabel('saved', false)).toBe('Đã lưu');
    expect(getBatchItemLabel('failed', true)).toBe('Gián đoạn');
    expect(getBatchItemLabel('failed', false)).toBe('Gián đoạn');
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
    expect(calculateBatchProgress(null)).toEqual({ completedBytes: 0, totalBytes: 0, percent: 0 });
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
    const result = calculateBatchProgress(snapshot);
    expect(result).toEqual({ completedBytes: 3000, totalBytes: 3000, percent: 100 });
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
    // completedBytes: 1000 (from f1) + 1000 (from f2) = 2000. Total = 4000. Percent = 50%
    expect(result.completedBytes).toBe(2000);
    expect(result.totalBytes).toBe(4000);
    expect(result.percent).toBe(50);
  });

  it('calculateBatchProgress handles empty done snapshot, NaN entry sizes, verified/saving items, and stopped partial progress', () => {
    expect(calculateBatchProgress({
      batchId: 'empty-done',
      direction: 'receive',
      stage: 'done',
      currentIndex: 0,
      entries: []
    })).toEqual({ completedBytes: 0, totalBytes: 0, percent: 100 });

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
    expect(calculateBatchProgress(nanBatch)).toEqual({ completedBytes: 1000, totalBytes: 2000, percent: 50 });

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
    expect(calculateBatchProgress(savingBatch)).toEqual({ completedBytes: 2000, totalBytes: 2000, percent: 100 });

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
    expect(calculateBatchProgress(stoppedBatch)).toEqual({ completedBytes: 1500, totalBytes: 2000, percent: 75 });
  });
});
