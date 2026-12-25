import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyStop, TRANSPORT_LOSS_CODES } from './transfer-lifecycle';
import type { TransferRecord } from '../storage/storage-types';
import { cleanupTransfers, epoch, file, fixture } from '../../../tests/unit/transfer-fixture';

afterEach(() => cleanupTransfers());

const controlTypes = (raw: string[]) =>
  raw.map(value => JSON.parse(value) as { type: string; code?: string });

describe('classifyStop', () => {
  it('treats every transport-loss code as paused on an open channel', () => {
    for (const code of TRANSPORT_LOSS_CODES) {
      expect(classifyStop(code, 'open')).toEqual({ stage: 'paused' });
    }
  });

  it('treats any code as paused once the channel is not open', () => {
    for (const state of ['connecting', 'closing', 'closed']) {
      expect(classifyStop('BLOCK_HASH_MISMATCH', state)).toEqual({ stage: 'paused' });
    }
  });

  it('keeps genuine failures on an open channel unchanged', () => {
    expect(classifyStop('BLOCK_HASH_MISMATCH', 'open')).toEqual({
      stage: 'failed',
      code: 'BLOCK_HASH_MISMATCH'
    });
    expect(classifyStop('STORAGE_FAILED', 'open')).toEqual({
      stage: 'failed',
      code: 'STORAGE_FAILED'
    });
  });
});

describe('failure routing', () => {
  it('a corrupt block on an open channel still fails and sends ERROR', async () => {
    const f = fixture();
    f.a.corrupt = true;
    await f.sender.offer(file(1048576));
    await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('failed'));
    expect(controlTypes(f.b.controls)).toContainEqual({
      type: 'ERROR',
      epoch: expect.any(String),
      transferId: expect.any(String),
      code: 'BLOCK_HASH_MISMATCH'
    });
    await vi.waitFor(() => expect(f.target.record?.stage).toBe('failed'));
  });

  it('a receiver interrupted by channel close persists storage stage paused', async () => {
    const f = fixture();
    let release!: () => void;
    f.target.hold(new Promise<void>(resolve => (release = resolve)));
    try {
      void f.sender.offer(file(2 * 1048576)).catch(() => {});
      await vi.waitFor(() => expect(f.receiver.progress?.bytesReceived).toBe(2 * 1048576), {
        timeout: 5000
      });
      f.b.close();
    } finally {
      release?.();
    }
    await vi.waitFor(() => expect(f.target.record?.stage).toBe('paused'), { timeout: 5000 });
    expect(f.receiver.progress?.stage).toBe('paused');
    expect(f.sender.progress?.stage).toBe('paused');
    expect(controlTypes(f.b.controls).some(m => m.type === 'ERROR')).toBe(false);
  });

  it('a peer ERROR with a transport-loss code pauses instead of failing', async () => {
    const f = fixture();
    let release!: () => void;
    f.target.hold(new Promise<void>(resolve => (release = resolve)));
    try {
      void f.sender.offer(file(10 * 1048576)).catch(() => {});
      // The sender has used its full credit and is waiting for a CHECKPOINT_ACK.
      await vi.waitFor(() => expect(f.sender.progress?.bytesQueued).toBe(8 * 1048576), {
        timeout: 10000
      });
      const transferId = f.sender.progress!.transferId;
      // An older peer may report its own transport loss as ERROR CHANNEL_CLOSED.
      f.b.send(JSON.stringify({ type: 'ERROR', epoch, transferId, code: 'CHANNEL_CLOSED' }));
      await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('paused'), { timeout: 5000 });
    } finally {
      release?.();
    }
    expect(controlTypes(f.a.controls).some(m => m.type === 'ERROR')).toBe(false);
  }, 15000);
});

describe('resume rejection', () => {
  const bytes = new Uint8Array(1048576 + 17).fill(31);
  const id = '550e8400-e29b-41d4-a716-446655440000';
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

  it('FILE_REJECT USER_REJECTED on a receiver-side resume sets storage stage cancelled', async () => {
    const f = fixture();
    f.target.seed(record, bytes.slice(0, 1048576));
    await f.receiver.requestResume(record);
    await vi.waitFor(() => expect(f.resumeOffers).toHaveLength(1));
    f.sender.reject(id);
    await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('cancelled'));
    await vi.waitFor(() => expect(f.target.record?.stage).toBe('cancelled'));
  });

  it('other FILE_REJECT codes on a resume leave the storage stage resumable', async () => {
    const f = fixture();
    f.target.seed(record, bytes.slice(0, 1048576));
    await f.receiver.requestResume(record);
    await vi.waitFor(() => expect(f.resumeOffers).toHaveLength(1));
    f.sender.reject(id, 'TRANSFER_BUSY');
    await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('cancelled'));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.target.record?.stage).not.toBe('cancelled');
  });

  it('a resume request that loses authority stays paused and can be retried', async () => {
    const f = fixture();
    f.target.seed(record, bytes.slice(0, 1048576));
    f.goOffline();
    await expect(f.receiver.requestResume(record)).rejects.toThrow('CONTROL_UNAVAILABLE');
    expect(f.target.record?.stage).toBe('paused');
    expect(f.receiver.progress?.stage).toBe('paused');
    expect(f.receiver.busy()).toBe(false);
    expect(controlTypes(f.b.controls).some(m => m.type === 'ERROR')).toBe(false);

    f.goOnline();
    await f.receiver.requestResume(record);
    await vi.waitFor(() => expect(f.resumeOffers).toHaveLength(1));
    expect(f.resumeOffers[0]!.checkpoint.durableOffset).toBe(1048576);
    expect(f.target.record?.stage).toBe('paused');
  });

  it('a resume request with a genuine failure still marks the record failed', async () => {
    const f = fixture();
    f.target.seed(record, bytes.slice(0, 1048576));
    const other = { ...record, manifest: { ...record.manifest, name: 'other.bin' } };
    await expect(f.receiver.requestResume(other)).rejects.toThrow('MANIFEST_MISMATCH');
    expect(f.receiver.progress?.stage).toBe('failed');
    await vi.waitFor(() => expect(f.target.record?.stage).toBe('failed'));
  });
});
