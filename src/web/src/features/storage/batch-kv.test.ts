import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BatchKvStore, BATCH_SESSION_TTL_MS, type StoredBatchSession } from './batch-kv';

describe('BatchKvStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('saves and retrieves active batch sessions', async () => {
    const store = new BatchKvStore();
    const session: StoredBatchSession = {
      batchId: 'batch-1',
      role: 'receiver',
      folderName: 'Downloads/Photos',
      completedIndices: [],
      files: [
        { index: 0, transferId: 't-0', name: 'photo1.jpg', size: 1000, status: 'pending' },
        { index: 1, transferId: 't-1', name: 'photo2.jpg', size: 2000, status: 'pending' }
      ],
      updatedAt: Date.now()
    };

    await store.saveBatchSession(session);
    const retrieved = await store.getBatchSession('batch-1');

    expect(retrieved).not.toBeNull();
    expect(retrieved?.batchId).toBe('batch-1');
    expect(retrieved?.files).toHaveLength(2);
  });

  it('marks file as completed and updates timestamp', async () => {
    const store = new BatchKvStore();
    const session: StoredBatchSession = {
      batchId: 'batch-2',
      role: 'receiver',
      completedIndices: [],
      files: [
        { index: 0, transferId: 't-0', name: 'doc1.pdf', size: 1000, status: 'pending' },
        { index: 1, transferId: 't-1', name: 'doc2.pdf', size: 2000, status: 'pending' }
      ],
      updatedAt: Date.now()
    };

    await store.saveBatchSession(session);
    await store.markFileCompleted('batch-2', 0);

    const updated = await store.getBatchSession('batch-2');
    expect(updated?.completedIndices).toEqual([0]);
    expect(updated?.files[0].status).toBe('saved');
    expect(updated?.files[1].status).toBe('pending');
  });

  it('expires and deletes session after 24 hours (TTL)', async () => {
    const store = new BatchKvStore();
    const session: StoredBatchSession = {
      batchId: 'batch-expired',
      role: 'receiver',
      completedIndices: [0],
      files: [{ index: 0, transferId: 't-0', name: 'old.txt', size: 100, status: 'saved' }],
      updatedAt: Date.now()
    };

    await store.saveBatchSession(session);

    // Advance time past 24 hours
    vi.advanceTimersByTime(BATCH_SESSION_TTL_MS + 1000);

    const retrieved = await store.getBatchSession('batch-expired');
    expect(retrieved).toBeNull();

    // Listing active sessions should also be empty
    const list = await store.listActiveSessions();
    expect(list).toHaveLength(0);
  });

  it('removes batch session on demand', async () => {
    const store = new BatchKvStore();
    const session: StoredBatchSession = {
      batchId: 'batch-del',
      role: 'receiver',
      completedIndices: [],
      files: [],
      updatedAt: Date.now()
    };

    await store.saveBatchSession(session);
    await store.removeBatchSession('batch-del');

    expect(await store.getBatchSession('batch-del')).toBeNull();
  });
});
