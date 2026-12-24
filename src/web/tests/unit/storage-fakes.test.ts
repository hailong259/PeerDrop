import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { DurableStorage } from '../../src/features/storage/storage-engine';
import type { TransferRecord } from '../../src/features/storage/storage-types';
import { FakeJournal, FakeLockedFile, FakeLog, delayByOp, storageFakes } from './storage-fakes';

const id = '550e8400-e29b-41d4-a716-446655440000';
const record = (nextBlockIndex = 0): TransferRecord => ({
  schemaVersion: 1,
  manifest: {
    protocolVersion: 2,
    transferId: id,
    size: 2 * 1048576,
    fastFingerprint: 'b'.repeat(64),
    integrityBlockSize: 1048576,
    name: 'fake.bin',
    mimeType: '',
    lastModified: 1
  },
  checkpoint: { durableOffset: nextBlockIndex * 1048576, nextBlockIndex },
  stage: 'transferring',
  updatedAt: 0,
  locator: `${id}.partial`
});
const block = (index: number) => ({ transferId: id, index, length: 1048576, sha256: 'a' });

describe('storage fakes', () => {
  it('round-trips bytes and logs start/end in call order', async () => {
    const log = new FakeLog(),
      file = new FakeLockedFile('x', log);
    expect(await file.write(new Uint8Array([1, 2, 3]), 4)).toBe(3);
    const out = new Uint8Array(7);
    expect(await file.read(out, 0)).toBe(7);
    expect([...out]).toEqual([0, 0, 0, 0, 1, 2, 3]);
    await file.truncate(5);
    expect(await file.size()).toBe(5);
    expect(log.labels()).toEqual([
      'write:start',
      'write:end',
      'read:start',
      'read:end',
      'truncate:start',
      'truncate:end',
      'size:start',
      'size:end'
    ]);
  });

  it('records journal transactions with their blocks', async () => {
    const journal = new FakeJournal();
    await journal.commit(record(1), block(0));
    await journal.commitMany(record(3), [block(1), block(2)]);
    expect(journal.commitTransactions().map(t => [t.kind, t.blocks.map(b => b.index)])).toEqual([
      ['commit', [0]],
      ['commitMany', [1, 2]]
    ]);
    expect((await journal.get(id))?.checkpoint.nextBlockIndex).toBe(3);
    await journal.rollback(record(1));
    expect(await journal.block(id, 0)).not.toBeNull();
    expect(await journal.block(id, 1)).toBeNull();
  });

  it('aborts an operation without effect when the delay hook throws', async () => {
    const { journal, log } = storageFakes(op => {
      if (op === 'commit') throw new Error('crash');
    });
    await expect(journal.commit(record(1), block(0))).rejects.toThrow('crash');
    expect(journal.transactions).toHaveLength(0);
    expect(await journal.block(id, 0)).toBeNull();
    expect(log.find('commit', 'error')).toHaveLength(1);
  });

  it('lets delays reorder overlapping operations', async () => {
    const log = new FakeLog(),
      journal = new FakeJournal(log, delayByOp({ commit: 20 })),
      file = new FakeLockedFile('x', log);
    const committing = journal.commit(record(1), block(0));
    await file.write(new Uint8Array(1), 1048576);
    await committing;
    expect(log.labels()).toEqual(['commit:start', 'write:start', 'write:end', 'commit:end']);
  });

  it('drives delays from a fast-check scheduler', async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), async s => {
        const { journal } = storageFakes(() => s.schedule(Promise.resolve()));
        const done = Promise.all([
          journal.commit(record(1), block(0)),
          journal.commitMany(record(3), [block(1), block(2)])
        ]);
        await s.waitAll();
        await done;
        expect(journal.commitTransactions()).toHaveLength(2);
        expect(journal.blocks.size).toBe(3);
      }),
      { numRuns: 100 }
    );
  });

  it('backs the real DurableStorage commit path', async () => {
    const { io, journal, files } = storageFakes();
    const storage = new DurableStorage(io, journal),
      bytes = new Uint8Array(1048576).fill(7),
      sha = createHash('sha256').update(bytes).digest('hex');
    await storage.create(record().manifest);
    expect(await storage.commitBlock(id, 0, bytes, sha)).toMatchObject({
      durableOffset: 1048576,
      nextBlockIndex: 1
    });
    expect(journal.commitTransactions()[0]?.blocks).toEqual([
      { transferId: id, index: 0, length: 1048576, sha256: sha }
    ]);
    expect(files.get(`${id}.partial`)?.bytes()).toEqual(bytes);
  });
});
