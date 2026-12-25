import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DurableStorage } from './storage-engine';
import type { FileManifest } from '../transfer/protocol-types';
import { type FakeDelay, delayByOp, storageFakes } from '../../../tests/unit/storage-fakes';

const MiB = 1048576;
const id = '7a2d3c4b-5e6f-4a1b-8c9d-0e1f2a3b4c5d';
const locator = `${id}.partial`;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const blocks = [1, 2, 3, 4].map(fill => new Uint8Array(MiB).fill(fill));

function manifest(count = blocks.length): FileManifest {
  return {
    protocolVersion: 2,
    transferId: id,
    size: count * MiB,
    fastFingerprint: 'b'.repeat(64),
    integrityBlockSize: MiB,
    name: 'pipeline.bin',
    mimeType: '',
    lastModified: 1
  };
}

async function setup(delay: FakeDelay = delayByOp({ commitMany: 15 })) {
  const fakes = storageFakes(delay),
    storage = new DurableStorage(fakes.io, fakes.journal);
  await storage.create(manifest());
  const begin = (index: number, hash = sha(blocks[index]!)) =>
    storage.beginCommit(id, index, blocks[index]!, hash);
  return { ...fakes, storage, begin };
}

describe('DurableStorage two-stage commit', () => {
  it('validates against the write cursor, ahead of the journaled checkpoint', async () => {
    const { storage, journal, begin } = await setup();
    const zero = begin(0),
      one = begin(1);
    await one.written;
    // Block 1 is written while block 0's journal transaction is still in flight.
    expect(journal.records.get(id)?.checkpoint.nextBlockIndex).toBe(0);
    await Promise.all([zero.committed, one.committed]);
    const repeat = begin(1);
    await expect(repeat.written).rejects.toThrow('STORAGE_BLOCK_INVALID');
    await expect(repeat.committed).rejects.toThrow('STORAGE_BLOCK_INVALID');
    await storage.close(id);
  });

  it('poisons later blocks after a stage A error and recovers the committed prefix', async () => {
    const { storage, journal, files, begin } = await setup();
    const zero = begin(0),
      one = begin(1, '0'.repeat(64)),
      two = begin(2);
    // Attach the rejection checks now: stage A fails before block 0's transaction completes.
    const rejected = [one.committed, two.written, two.committed].map(p =>
      expect(p).rejects.toThrow('BLOCK_HASH_MISMATCH')
    );
    expect((await zero.committed).durableOffset).toBe(MiB);
    await Promise.all(rejected);
    expect(files.get(locator)?.bytes()).toEqual(blocks[0]);
    expect(journal.records.get(id)?.checkpoint.nextBlockIndex).toBe(1);
    // Recovery clears the poison and resumes from the journaled checkpoint.
    expect((await storage.recover(id)).checkpoint.nextBlockIndex).toBe(1);
    expect((await begin(1).committed).nextBlockIndex).toBe(2);
    await storage.close(id);
  });

  it('rejects every block of a failed journal group and every later block', async () => {
    let transactions = 0;
    const delay = delayByOp({ commitMany: 15 });
    const { storage, journal, begin } = await setup(async (op, detail) => {
      await delay(op, detail);
      if (op === 'commitMany' && ++transactions === 2) throw new Error('IDB_ABORTED');
    });
    const zero = begin(0),
      one = begin(1),
      two = begin(2);
    const rejected = [one.committed, two.committed].map(p =>
      expect(p).rejects.toThrow('IDB_ABORTED')
    );
    expect((await zero.committed).durableOffset).toBe(MiB);
    await Promise.all(rejected);
    expect(journal.commitTransactions().map(t => t.blocks.map(b => b.index))).toEqual([[0]]);
    await expect(begin(3).committed).rejects.toThrow('IDB_ABORTED');
    expect(journal.records.get(id)?.checkpoint.nextBlockIndex).toBe(1);
    await storage.close(id);
  });

  it('drains pending commits before verify and close', async () => {
    const { storage, journal, begin } = await setup();
    const pending = blocks.map((_, index) => begin(index).committed);
    expect(await storage.verify(id)).toBe(true);
    const checkpoints = await Promise.all(pending);
    expect(checkpoints.map(c => c.nextBlockIndex)).toEqual([1, 2, 3, 4]);
    expect(journal.records.get(id)?.stage).toBe('verified');

    const second = await setup();
    const committed = second.begin(0).committed;
    await second.storage.close(id);
    await committed;
    expect(second.journal.records.get(id)?.checkpoint.nextBlockIndex).toBe(1);
  });

  it('returns non-negative stage timings and keeps them out of the journal', async () => {
    const { storage, journal, begin } = await setup();
    const checkpoints = await Promise.all(blocks.map((_, index) => begin(index).committed));
    for (const { timings } of checkpoints) {
      expect(timings).toBeDefined();
      for (const value of Object.values(timings!)) expect(value).toBeGreaterThanOrEqual(0);
    }
    expect(journal.records.get(id)?.checkpoint).toEqual({
      durableOffset: 4 * MiB,
      nextBlockIndex: 4
    });
    await storage.close(id);
  });
});
