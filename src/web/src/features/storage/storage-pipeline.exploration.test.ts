import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DurableStorage } from './storage-engine';
import type { Checkpoint } from './storage-types';
import type { FileManifest } from '../transfer/protocol-types';
import { delayByOp, storageFakes } from '../../../tests/unit/storage-fakes';

/**
 * Bug condition exploration (bugfix spec `android-wifi-transfer-reliability`, task 2.5).
 *
 * Defect 1.6 / Requirement 2.6: the receiver commits each 1 MiB block strictly in sequence.
 * `DurableStorage.commitBlock` validates against the journaled checkpoint, the storage worker
 * chain awaits each whole operation, and every block runs its own journal transaction. So the
 * hash and write of block N+1 cannot start until block N's journal transaction has finished.
 *
 * The driver mirrors production: the receiver keeps up to 4 commits pending
 * (`MAX_PENDING_COMMITS`) and the storage worker serializes them on a chain. With the fixed
 * two-stage API (`beginCommit` returning `{ written, committed }`) the chain advances on
 * `written`, as the design specifies for `storage-worker-runtime.ts`. Without it, the chain
 * advances only when `commitBlock` settles, which is the current worker behavior.
 *
 * The overlap and grouping tests encode the expected behavior and FAIL on the unfixed code.
 * The ordering test guards the durability contract (Requirement 3.5) and passes on both.
 */

const MiB = 1048576;
const id = '6f1c2b8e-3d4a-4b5c-9e7f-0a1b2c3d4e5f';
const BLOCKS = 6;
const SIZE = 5 * MiB + MiB / 2;
const MAX_PENDING_COMMITS = 4;

interface PipelinedCommit {
  written: Promise<unknown>;
  committed: Promise<Checkpoint>;
}
type BeginCommit = (
  transferId: string,
  index: number,
  bytes: Uint8Array,
  expectedSha256: string
) => PipelinedCommit | Promise<PipelinedCommit>;

function manifest(): FileManifest {
  return {
    protocolVersion: 2,
    transferId: id,
    size: SIZE,
    fastFingerprint: 'b'.repeat(64),
    integrityBlockSize: MiB,
    name: 'pipeline.bin',
    mimeType: '',
    lastModified: 1
  };
}

function sourceBytes() {
  const bytes = new Uint8Array(SIZE);
  for (let i = 0; i < SIZE; i++) bytes[i] = (i * 31 + (i >>> 20)) & 0xff;
  return bytes;
}

/** Storage worker dispatcher: one serial chain, advanced on `written` when pipelining exists. */
function workerDispatcher(storage: DurableStorage) {
  const begin = Reflect.get(storage, 'beginCommit') as BeginCommit | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  return (index: number, bytes: Uint8Array, sha: string): Promise<Checkpoint> => {
    const started = chain.then(async (): Promise<PipelinedCommit> => {
      if (begin) return begin.call(storage, id, index, bytes, sha);
      const checkpoint = await storage.commitBlock(id, index, bytes, sha);
      return { written: Promise.resolve(), committed: Promise.resolve(checkpoint) };
    });
    chain = started.then(op => op.written).catch(() => {});
    return started.then(op => op.committed);
  };
}

async function receiveAllBlocks() {
  const fakes = storageFakes(delayByOp({ commit: 20, commitMany: 20 }));
  const storage = new DurableStorage(fakes.io, fakes.journal);
  const source = sourceBytes();
  await storage.create(manifest());
  const dispatch = workerDispatcher(storage);
  const resolved: Checkpoint[] = [];
  const pending: Promise<Checkpoint>[] = [];
  let maxPending = 0;
  for (let index = 0; index < BLOCKS; index++) {
    if (pending.length >= MAX_PENDING_COMMITS) await pending.shift();
    const bytes = source.slice(index * MiB, Math.min(SIZE, (index + 1) * MiB));
    const sha = createHash('sha256').update(bytes).digest('hex');
    const committed = dispatch(index, bytes, sha);
    void committed.then(
      checkpoint => resolved.push(checkpoint),
      () => {}
    );
    pending.push(committed);
    maxPending = Math.max(maxPending, pending.length);
  }
  await Promise.all(pending);
  return { ...fakes, source, resolved, maxPending };
}

describe('receiver block commit pipeline (bug condition exploration)', () => {
  it('starts the write of block 1 before the journal transaction of block 0 completes', async () => {
    const { log } = await receiveAllBlocks();
    const writeBlock1 = log.find('write', 'start').find(e => e.indexes?.includes(1));
    const journalBlock0 = log.events.find(
      e =>
        (e.op === 'commit' || e.op === 'commitMany') && e.phase === 'end' && e.indexes?.includes(0)
    );
    expect(writeBlock1, 'block 1 was never written').toBeDefined();
    expect(journalBlock0, 'block 0 was never journaled').toBeDefined();
    expect(
      writeBlock1!.seq,
      `write:start(block 1) seq ${writeBlock1!.seq} must precede ` +
        `${journalBlock0!.op}:end(block 0) seq ${journalBlock0!.seq}; order: ${log.labels().join(' ')}`
    ).toBeLessThan(journalBlock0!.seq);
  });

  it('groups journal records into fewer transactions than blocks', async () => {
    const { journal } = await receiveAllBlocks();
    const groups = journal.commitTransactions().map(t => t.blocks.map(b => b.index));
    expect(groups.length, `journal transactions: ${JSON.stringify(groups)}`).toBeLessThan(BLOCKS);
  });

  it('resolves checkpoints in strictly increasing order and stores identical bytes', async () => {
    const { resolved, files, source, maxPending } = await receiveAllBlocks();
    expect(resolved.map(c => c.durableOffset)).toEqual(
      Array.from({ length: BLOCKS }, (_, i) => Math.min(SIZE, (i + 1) * MiB))
    );
    expect(maxPending).toBeLessThanOrEqual(MAX_PENDING_COMMITS);
    // Buffer.equals: a deep toEqual over 5.5 MiB takes seconds and times out under load.
    const stored = files.get(`${id}.partial`)?.bytes();
    expect(stored && Buffer.from(stored).equals(Buffer.from(source))).toBe(true);
  });
});
