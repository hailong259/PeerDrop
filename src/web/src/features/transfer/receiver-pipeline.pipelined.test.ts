import { afterEach, describe, expect, it, vi } from 'vitest';
import { DurableStorage } from '../storage/storage-engine';
import { parseControl } from './protocol-types';
import { BLOCK_BYTES } from './protocol-validation';
import { cleanupTransfers, fixture } from '../../../tests/unit/transfer-fixture';
import { delayByOp, storageFakes } from '../../../tests/unit/storage-fakes';

afterEach(() => cleanupTransfers());

const BLOCKS = 10;

function pattern(size: number) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >>> 20) * 7) & 0xff;
  return bytes;
}

// Requirement 2.6 end to end: the receiver keeps several commits in flight, so the two-stage
// DurableStorage groups journal records and overlaps the next write with the journal commit.
describe('receiver pipelined commits with DurableStorage', () => {
  it('overlaps writes with journal commits, groups transactions and ACKs in order', async () => {
    // Journal transactions take 20 ms. The first one also waits until block 3's write starts
    // (blocks 1 and 2 are then written and queued), so a slow sender under CI load cannot hide
    // the overlap. The 2 s fallback keeps a serial receiver from deadlocking the test.
    const journalDelay = delayByOp({ commitMany: 20 });
    let openGate!: () => void;
    const gate = new Promise<void>(resolve => {
      openGate = resolve;
      setTimeout(resolve, 2000);
    });
    let firstTransaction = true;
    const fakes = storageFakes(async (op, detail) => {
      if (op === 'write' && (detail.indexes?.[0] ?? 0) >= 3) openGate();
      if (op === 'commitMany' && firstTransaction) {
        firstTransaction = false;
        await gate;
      }
      await journalDelay(op, detail);
    });
    const storage = new DurableStorage(fakes.io, fakes.journal);
    const f = fixture({ receiverStorage: storage });
    const source = pattern(BLOCKS * BLOCK_BYTES);

    await f.sender.offer(new File([source], 'pipelined.bin', { lastModified: 1 }));
    await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'), {
      timeout: 10000,
      interval: 5
    });

    const transferId = f.offers[0]!.transferId;
    const stored = fakes.files.get(`${transferId}.partial`)!.bytes();
    expect(Buffer.from(stored).equals(Buffer.from(source))).toBe(true);
    const messages = f.b.controls.map(raw => parseControl(raw));
    expect(messages.some(m => m.type === 'FILE_VERIFIED')).toBe(true);

    const acks = messages.flatMap(m => (m.type === 'CHECKPOINT_ACK' ? [m.durableOffset] : []));
    expect(acks).toEqual(Array.from({ length: BLOCKS }, (_, i) => (i + 1) * BLOCK_BYTES));

    const transactions = fakes.journal.commitTransactions();
    expect(transactions.flatMap(t => t.blocks.map(b => b.index))).toEqual(
      Array.from({ length: BLOCKS }, (_, i) => i)
    );
    expect(transactions.length).toBeLessThan(BLOCKS);

    // Some block N+1 write starts before the journal transaction holding block N ends.
    const writeStarts = fakes.log.find('write', 'start');
    const overlapped = fakes.log
      .find('commitMany', 'end')
      .some(end =>
        end.indexes!.some(n => writeStarts.some(w => w.indexes![0] === n + 1 && w.seq < end.seq))
      );
    expect(overlapped).toBe(true);
  }, 20000);
});
