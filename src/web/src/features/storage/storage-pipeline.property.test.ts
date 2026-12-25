/**
 * Storage pipeline property tests (bugfix spec `android-wifi-transfer-reliability`).
 *
 * Property 6 (task 3.2): crash recovery after pipelined commits. This is a preservation property:
 * it passes on the serial `commitBlock` and must keep passing once the two-stage, grouped commit
 * (`beginCommit`) exists. The test therefore drives storage through the public `DurableStorage`
 * API, the same way the storage worker does: up to 4 pending commits on one serial chain, advanced
 * on `written` when `beginCommit` exists and on the settled `commitBlock` otherwise.
 *
 * A crash is fail-stop. From the crash point on, every boundary, file, and journal operation of the
 * old instance throws before it takes effect. The restart releases the file locks, builds a new
 * `DurableStorage` over the surviving fake file and journal, and calls `recover`.
 *
 * Property 5 (task 5.4): the pipelined, grouped commit preserves ordering and durability. It uses
 * the same driver and checks the FakeLog event order and the FakeJournal transactions. Ordering and
 * durability run under `fc.scheduler`, which settles the hash, write, flush, and journal delays in
 * a random order. The scheduler has no notion of duration, so "journal delay > write delay" is
 * checked in a second property with explicit millisecond delays (see the overlap note there).
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { DurableStorage } from './storage-engine';
import type { Checkpoint, LockedFile, StorageBoundary, StorageIo } from './storage-types';
import type { FileManifest } from '../transfer/protocol-types';
import {
  type FakeDelay,
  type FakeJournal,
  type FakeOp,
  delayByOp,
  storageFakes
} from '../../../tests/unit/storage-fakes';

const MiB = 1048576;
const MAX_PENDING_COMMITS = 4;
const transferId = '6f1c2b8e-3d4a-4b5c-9e7f-0a1b2c3d4e5f';
const locator = `${transferId}.partial`;

// ---------------------------------------------------------------------------------------------
// Shared helpers (reused by Property 5 in task 5.4).
// ---------------------------------------------------------------------------------------------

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

function manifest(size: number): FileManifest {
  return {
    protocolVersion: 2,
    transferId,
    size,
    fastFingerprint: 'b'.repeat(64),
    integrityBlockSize: MiB,
    name: 'pipeline.bin',
    mimeType: '',
    lastModified: 1
  };
}

/** Seed-dependent content (xorshift32), so a block written at the wrong offset fails its hash. */
function content(size: number, seed: number): Uint8Array {
  const words = new Uint32Array(Math.ceil(size / 4));
  let x = seed >>> 0 || 0x9e3779b9;
  for (let i = 0; i < words.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    words[i] = x >>> 0;
  }
  return new Uint8Array(words.buffer, 0, size);
}

function sha256Hex(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function blockRange(size: number, index: number) {
  const offset = index * MiB;
  return { offset, length: Math.min(MiB, size - offset) };
}

/** Optional probes into the driver. Property 6 passes none. */
interface DriveObserver {
  /** Block `index` is handed to storage now (its stage A starts in this microtask run). */
  dispatched?(index: number): void;
  /** Block `index`'s checkpoint has just resolved. */
  committed?(index: number, checkpoint: Checkpoint): void;
}

/** Storage worker dispatcher: one serial chain, advanced on `written` when pipelining exists. */
function workerDispatcher(storage: DurableStorage, id: string, observer: DriveObserver = {}) {
  const begin = Reflect.get(storage, 'beginCommit') as BeginCommit | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  return (index: number, bytes: Uint8Array, sha: string): Promise<Checkpoint> => {
    const started = chain.then(async (): Promise<PipelinedCommit> => {
      observer.dispatched?.(index);
      if (begin) {
        const op = await begin.call(storage, id, index, bytes, sha);
        void op.committed.then(
          checkpoint => observer.committed?.(index, checkpoint),
          () => {}
        );
        return op;
      }
      const checkpoint = await storage.commitBlock(id, index, bytes, sha);
      observer.committed?.(index, checkpoint);
      return { written: Promise.resolve(), committed: Promise.resolve(checkpoint) };
    });
    chain = started.then(op => op.written).catch(() => {});
    return started.then(op => op.committed);
  };
}

/**
 * Receiver-side driver: sends every block with at most 4 commits pending, stops issuing blocks
 * once `stop()` is true, and waits for every issued commit to settle.
 */
async function driveBlocks(
  storage: DurableStorage,
  source: Uint8Array,
  stop: () => boolean = () => false,
  observer: DriveObserver = {}
) {
  const dispatch = workerDispatcher(storage, transferId, observer);
  const blocks = Math.ceil(source.length / MiB);
  const resolved: Checkpoint[] = [];
  const pending: Promise<Checkpoint>[] = [];
  const issued: Promise<Checkpoint>[] = [];
  for (let index = 0; index < blocks && !stop(); index++) {
    if (pending.length >= MAX_PENDING_COMMITS) await pending.shift()!.catch(() => {});
    if (stop()) break;
    const { offset, length } = blockRange(source.length, index);
    const bytes = source.subarray(offset, offset + length);
    const committed = dispatch(index, bytes, sha256Hex(bytes));
    void committed.then(
      checkpoint => resolved.push(checkpoint),
      () => {}
    );
    pending.push(committed);
    issued.push(committed);
  }
  await Promise.allSettled(issued);
  return { resolved };
}

// ---------------------------------------------------------------------------------------------
// Crash injection.
// ---------------------------------------------------------------------------------------------

/** Where the crash happens, relative to the stage of block `block` (or the first later block). */
type CrashPhase = 'hash' | 'write' | 'write-complete' | 'flush' | 'journal' | 'journal-commit';
interface CrashPoint {
  block: number;
  phase: CrashPhase;
  /** For `write`: fraction of the block written before the crash (torn write). */
  partial: number;
}
type OpDelays = Partial<Record<FakeOp, number>>;

class CrashError extends Error {
  constructor() {
    super('SIMULATED_CRASH');
  }
}

/**
 * Fail-stop crash controller. `hash` and `write-complete` fire on the storage boundaries (counted
 * per block, since stage A is serial per transfer). `write` fires inside the file write and can
 * leave a torn prefix. `flush` fires before a flush following a write of the target block.
 * `journal` fires before a journal transaction that contains the target block or a later one,
 * and `journal-commit` fires on the boundary after such a transaction has been applied.
 */
class CrashController {
  crashed = false;
  private armed: CrashPoint | null = null;
  private boundaryCalls = new Map<StorageBoundary, number>();
  private lastWritten = -1;
  private lastJournaled = -1;
  constructor(private delays: OpDelays = {}) {}

  arm(point: CrashPoint) {
    this.armed = point;
  }
  /** Restart: the old instance is gone, new operations run normally. */
  restart() {
    this.armed = null;
    this.crashed = false;
  }
  private guard() {
    if (this.crashed) throw new CrashError();
  }
  private hits(phase: CrashPhase, index: number) {
    return this.armed !== null && this.armed.phase === phase && index >= this.armed.block;
  }
  private crash(): never {
    this.crashed = true;
    this.armed = null;
    throw new CrashError();
  }

  readonly delay: FakeDelay = async (op, detail) => {
    this.guard();
    const ms = this.delays[op];
    if (ms) await new Promise<void>(resolve => setTimeout(resolve, ms));
    // An operation still waiting when the process died never takes effect.
    this.guard();
    if (op === 'flush' && this.hits('flush', this.lastWritten)) this.crash();
    if (op === 'commit' || op === 'commitMany') {
      const highest = Math.max(...(detail.indexes ?? [-1]));
      if (this.hits('journal', highest)) this.crash();
      this.lastJournaled = Math.max(this.lastJournaled, highest);
    }
  };

  readonly boundary = (name: StorageBoundary) => {
    this.guard();
    const calls = this.boundaryCalls.get(name) ?? 0;
    this.boundaryCalls.set(name, calls + 1);
    if (name === 'hash' && this.hits('hash', calls)) this.crash();
    if (name === 'write-complete' && this.hits('write-complete', calls)) this.crash();
    if (name === 'journal-commit' && this.hits('journal-commit', this.lastJournaled)) this.crash();
  };

  /** Wraps the fake io so file writes can crash mid-block. */
  wrapIo(io: StorageIo): StorageIo {
    return {
      open: async (id, name, create) => this.wrapFile(await io.open(id, name, create)),
      remove: name => io.remove(name)
    };
  }
  private wrapFile(inner: LockedFile): LockedFile {
    return {
      read: (bytes, offset) => inner.read(bytes, offset),
      write: async (bytes, offset) => {
        this.guard();
        const index = Math.floor(offset / MiB);
        this.lastWritten = Math.max(this.lastWritten, index);
        const armed = this.armed;
        if (armed && this.hits('write', index)) {
          const torn = Math.floor(armed.partial * bytes.length);
          if (torn > 0) await inner.write(bytes.subarray(0, torn), offset);
          this.crash();
        }
        return inner.write(bytes, offset);
      },
      flush: () => inner.flush(),
      size: () => inner.size(),
      truncate: size => inner.truncate(size),
      closeHandle: () => inner.closeHandle(),
      snapshot: () => inner.snapshot(),
      release: () => inner.release()
    };
  }
}

/**
 * Longest contiguous prefix that the surviving state proves: block records 0..k-1 inside the
 * journaled checkpoint, each with the expected length and a SHA-256 that matches the file bytes.
 */
function provenPrefix(journal: FakeJournal, fileBytes: Uint8Array, size: number) {
  const record = journal.records.get(transferId);
  if (!record) throw new Error('journal record missing after crash');
  let offset = 0,
    index = 0;
  while (index < record.checkpoint.nextBlockIndex) {
    const { length } = blockRange(size, index);
    if (length <= 0 || offset + length > record.checkpoint.durableOffset) break;
    if (offset + length > fileBytes.length) break;
    const block = journal.blocks.get(`${transferId}:${index}`);
    if (!block || block.length !== length) break;
    if (sha256Hex(fileBytes.subarray(offset, offset + length)) !== block.sha256) break;
    offset += length;
    index++;
  }
  return offset;
}

// ---------------------------------------------------------------------------------------------
// Generators.
// ---------------------------------------------------------------------------------------------

const crashCaseArb = fc.integer({ min: 1, max: 12 }).chain(blocks =>
  fc.record({
    blocks: fc.constant(blocks),
    /** Bytes missing from a full last block (0 = block-aligned size). */
    tail: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: MiB - 1 })),
    seed: fc.integer({ min: 1, max: 0xffffffff }),
    crash: fc.record({
      block: fc.integer({ min: 0, max: blocks - 1 }),
      phase: fc.constantFrom<CrashPhase>(
        'hash',
        'write',
        'write-complete',
        'flush',
        'journal',
        'journal-commit'
      ),
      partial: fc.oneof(
        fc.constant(0),
        fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true })
      )
    }),
    delays: fc.record({
      write: fc.integer({ min: 0, max: 2 }),
      flush: fc.integer({ min: 0, max: 2 }),
      commit: fc.integer({ min: 0, max: 3 }),
      commitMany: fc.integer({ min: 0, max: 3 })
    })
  })
);

// ---------------------------------------------------------------------------------------------
// Properties.
// ---------------------------------------------------------------------------------------------

describe('Property 6: crash recovery after pipelined commits', () => {
  /** **Validates: Requirements 3.5** */
  it('recovers at least the acknowledged checkpoint and exactly the proven prefix', async () => {
    await fc.assert(
      fc.asyncProperty(crashCaseArb, async ({ blocks, tail, seed, crash, delays }) => {
        const size = blocks * MiB - tail;
        const source = content(size, seed);
        const controller = new CrashController(delays);
        const fakes = storageFakes(controller.delay);
        const io = controller.wrapIo(fakes.io);

        // Run until the crash.
        const before = new DurableStorage(io, fakes.journal, controller.boundary);
        await before.create(manifest(size));
        controller.arm(crash);
        const { resolved } = await driveBlocks(before, source, () => controller.crashed);
        const acknowledged = Math.max(0, ...resolved.map(c => c.durableOffset));
        // Let any operation of the dead instance that is still waiting fail before the restart.
        await new Promise<void>(resolve => setTimeout(resolve, 10));

        // Restart: the tab died, its Web Lock is gone, the file and journal survive.
        for (const file of fakes.files.values()) await file.release();
        controller.restart();
        const surviving = fakes.files.get(locator)?.bytes() ?? new Uint8Array(0);
        const proven = provenPrefix(fakes.journal, surviving, size);

        const after = new DurableStorage(io, fakes.journal);
        const recovered = await after.recover(transferId);
        const { durableOffset, nextBlockIndex } = recovered.checkpoint;

        // (a) Nothing acknowledged before the crash is lost.
        expect(durableOffset).toBeGreaterThanOrEqual(acknowledged);
        // (b) The recovered offset is the longest prefix proven by the journal and the file bytes.
        expect(durableOffset).toBe(proven);
        // (c) It is a block boundary or the file size, consistent with `nextBlockIndex`.
        expect(durableOffset % MiB === 0 || durableOffset === size).toBe(true);
        expect(durableOffset).toBe(Math.min(size, nextBlockIndex * MiB));
        // (d) The unverified tail is truncated, and the kept prefix holds the source bytes.
        const file = fakes.files.get(locator)!.bytes();
        expect(file.length).toBe(durableOffset);
        expect(Buffer.from(file).equals(Buffer.from(source.subarray(0, durableOffset)))).toBe(true);
        // (e) The journal keeps exactly the block records of the recovered prefix.
        const kept = [...fakes.journal.blocks.values()]
          .filter(b => b.transferId === transferId)
          .map(b => b.index)
          .sort((x, y) => x - y);
        expect(kept).toEqual(Array.from({ length: nextBlockIndex }, (_, i) => i));
        expect(fakes.journal.records.get(transferId)?.checkpoint).toEqual(recovered.checkpoint);
        await after.close(transferId);
      }),
      { numRuns: 100 }
    );
  }, 180000);
});

// ---------------------------------------------------------------------------------------------
// Property 5: pipelined grouped commit.
// ---------------------------------------------------------------------------------------------

type Fakes = ReturnType<typeof storageFakes>;
type Boundary = (name: StorageBoundary) => void | Promise<void>;

/**
 * What the driver saw. Positions are `log.events.length` at the moment of the observation, so an
 * event with `seq < position` happened before it and an event with `seq >= position` after it.
 */
interface PipelineObservation {
  /** Log position when block i was handed to `beginCommit`, by index. */
  dispatchedAt: number[];
  /** Checkpoints in resolution order, with the log position at resolution. */
  resolutions: { index: number; checkpoint: Checkpoint; at: number }[];
  /** Most blocks handed to storage and not yet committed, seen at any dispatch. */
  maxPending: number;
}

/**
 * Creates the transfer with delays off, then drives every block with delays on. `run` wraps the
 * drive (the scheduler's `waitFor`); `delay` and `boundary` are only active during the drive.
 */
async function observePipeline(
  source: Uint8Array,
  delay: FakeDelay,
  boundary: Boundary,
  run: (task: Promise<unknown>) => Promise<unknown> = task => task
) {
  let active = false;
  const fakes = storageFakes((op, detail) => (active ? delay(op, detail) : undefined));
  const storage = new DurableStorage(fakes.io, fakes.journal, name =>
    active ? boundary(name) : undefined
  );
  await storage.create(manifest(source.length));
  const observation: PipelineObservation = { dispatchedAt: [], resolutions: [], maxPending: 0 };
  let committed = 0;
  active = true;
  await run(
    driveBlocks(storage, source, () => false, {
      dispatched: index => {
        observation.dispatchedAt[index] = fakes.log.events.length;
        observation.maxPending = Math.max(observation.maxPending, index + 1 - committed);
      },
      committed: (index, checkpoint) => {
        committed++;
        observation.resolutions.push({ index, checkpoint, at: fakes.log.events.length });
      }
    })
  );
  active = false;
  await storage.close(transferId);
  return { fakes, observation };
}

interface LoggedTransaction {
  indexes: number[];
  start: number;
  end: number;
}

/** Pairs journal commit start and end events. Asserts one transaction in flight at a time. */
function journalTransactions(fakes: Fakes): LoggedTransaction[] {
  const isCommit = (op: FakeOp) => op === 'commit' || op === 'commitMany';
  const starts = fakes.log.events.filter(e => isCommit(e.op) && e.phase === 'start');
  const ends = fakes.log.events.filter(e => isCommit(e.op) && e.phase !== 'start');
  expect(ends.map(e => e.phase)).toEqual(starts.map(() => 'end'));
  return starts.map((start, k) => {
    const end = ends[k]!;
    expect(end.indexes).toEqual(start.indexes);
    if (k + 1 < starts.length) expect(end.seq).toBeLessThan(starts[k + 1]!.seq);
    return { indexes: start.indexes ?? [], start: start.seq, end: end.seq };
  });
}

/** Storage flush policy: blocks 0 and 1, the last block, and every 8th block. */
function needsFlush(index: number, blocks: number) {
  return index <= 1 || index === blocks - 1 || (index + 1) % 8 === 0;
}

/** Ordering and durability checks shared by both Property 5 runs. Returns the transactions. */
function checkPipeline(source: Uint8Array, fakes: Fakes, observation: PipelineObservation) {
  const size = source.length,
    blocks = Math.ceil(size / MiB),
    events = fakes.log.events;
  const writeStart = new Map<number, number>(),
    writeEnd = new Map<number, number>();
  for (const e of events) {
    if (e.op !== 'write') continue;
    const index = e.indexes![0]!;
    if (e.phase === 'start' && !writeStart.has(index)) writeStart.set(index, e.seq);
    if (e.phase === 'end') writeEnd.set(index, e.seq);
  }
  const flushEnds = events.filter(e => e.op === 'flush' && e.phase === 'end').map(e => e.seq);

  // Transactions: at most one per block, each block in exactly one, in index order.
  const txns = journalTransactions(fakes);
  expect(fakes.journal.commitTransactions()).toHaveLength(txns.length);
  expect(txns.length).toBeLessThanOrEqual(blocks);
  expect(txns.flatMap(t => t.indexes)).toEqual(Array.from({ length: blocks }, (_, i) => i));
  const txnOf = new Map<number, LoggedTransaction>();
  for (const t of txns) for (const i of t.indexes) txnOf.set(i, t);

  // No journal transaction holds a block whose write (and required flush) had not completed.
  for (const t of txns)
    for (const i of t.indexes) {
      const ended = writeEnd.get(i);
      expect(ended, `write end of block ${i}`).toBeDefined();
      expect(ended!).toBeLessThan(t.start);
      if (!needsFlush(i, blocks)) continue;
      // The flush belongs to block i: after its write and before the next block's write.
      const limit = Math.min(t.start, writeStart.get(i + 1) ?? Infinity);
      expect(
        flushEnds.some(f => f > ended! && f < limit),
        `flush of block ${i} before its transaction`
      ).toBe(true);
    }

  // Checkpoints: one per block, strictly increasing, each after its transaction ended.
  const offsets = observation.resolutions.map(r => r.checkpoint.durableOffset);
  expect(observation.resolutions.map(r => r.index)).toEqual(
    Array.from({ length: blocks }, (_, i) => i)
  );
  for (let k = 1; k < offsets.length; k++) expect(offsets[k]!).toBeGreaterThan(offsets[k - 1]!);
  expect(offsets[offsets.length - 1]).toBe(size);
  for (const { index, checkpoint, at } of observation.resolutions) {
    expect(checkpoint.durableOffset).toBe(Math.min(size, (index + 1) * MiB));
    expect(checkpoint.nextBlockIndex).toBe(index + 1);
    expect(txnOf.get(index)!.end, `transaction end before checkpoint ${index}`).toBeLessThan(at);
  }

  // Memory bound, final bytes, and the final journaled checkpoint.
  expect(observation.maxPending).toBeLessThanOrEqual(MAX_PENDING_COMMITS);
  const file = fakes.files.get(locator)!.bytes();
  expect(Buffer.from(file).equals(Buffer.from(source))).toBe(true);
  expect(fakes.journal.records.get(transferId)?.checkpoint).toEqual({
    durableOffset: size,
    nextBlockIndex: blocks
  });
  return txns;
}

/** 1 to 24 blocks, biased small so 100 runs of 1 MiB blocks stay fast. */
const pipelineCaseArb = fc.record({
  blocks: fc.oneof(
    { arbitrary: fc.integer({ min: 1, max: 6 }), weight: 4 },
    { arbitrary: fc.integer({ min: 7, max: 24 }), weight: 1 }
  ),
  tail: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: MiB - 1 })),
  seed: fc.integer({ min: 1, max: 0xffffffff })
});

/** Ops whose completion the scheduler orders. The `hash` boundary stands in for hash time. */
const scheduledOps = new Set<FakeOp>(['write', 'flush', 'commit', 'commitMany']);

describe('Property 5: pipelined grouped commit preserves ordering and durability', () => {
  /** **Validates: Requirements 2.6, 3.5, 3.6** */
  it('keeps ordering and durability for any completion order of hash, write, flush, and journal', async () => {
    await fc.assert(
      fc.asyncProperty(pipelineCaseArb, fc.scheduler(), async ({ blocks, tail, seed }, s) => {
        const source = content(blocks * MiB - tail, seed);
        const { fakes, observation } = await observePipeline(
          source,
          (op, detail) =>
            scheduledOps.has(op)
              ? s.schedule(Promise.resolve(), `${op}[${(detail.indexes ?? []).join(',')}]`)
              : undefined,
          name => (name === 'hash' ? s.schedule(Promise.resolve(), 'hash') : undefined),
          task => s.waitFor(task)
        );
        checkPipeline(source, fakes, observation);
      }),
      { numRuns: 100 }
    );
  }, 180000);

  /**
   * Overlap with explicit millisecond delays. Stage A of block N starts when the worker chain hands
   * it to `beginCommit`, which follows block N-1's `written` within the same microtask run; the
   * engine starts its hash right there. The journal transaction holding block N-1 starts at the
   * same point and ends only after a timer of `journal` ms. So with `journal > write` (hence
   * `journal >= 1`), stage A of block N starts before that transaction ends, independent of real
   * hashing time. The `write:start` event is not used: it follows a real `crypto.subtle` hash whose
   * duration is not under test control, which would make the check timing-dependent.
   *
   * **Validates: Requirements 2.6, 3.5, 3.6**
   */
  it('starts stage A of block N+1 before stage B of block N completes when journal > write', async () => {
    const delaysArb = fc.record({
      hash: fc.integer({ min: 0, max: 2 }),
      write: fc.integer({ min: 0, max: 3 }),
      flush: fc.integer({ min: 0, max: 2 }),
      journal: fc.integer({ min: 0, max: 6 })
    });
    await fc.assert(
      fc.asyncProperty(pipelineCaseArb, delaysArb, async ({ blocks, tail, seed }, delays) => {
        const source = content(blocks * MiB - tail, seed);
        const { fakes, observation } = await observePipeline(
          source,
          delayByOp({
            write: delays.write,
            flush: delays.flush,
            commit: delays.journal,
            commitMany: delays.journal
          }),
          name =>
            name === 'hash' && delays.hash > 0
              ? new Promise<void>(resolve => setTimeout(resolve, delays.hash))
              : undefined
        );
        const txns = checkPipeline(source, fakes, observation);
        if (delays.journal > delays.write && blocks >= 2) {
          const txnOf = new Map<number, LoggedTransaction>();
          for (const t of txns) for (const i of t.indexes) txnOf.set(i, t);
          const overlapped = Array.from({ length: blocks - 1 }, (_, k) => k + 1).some(
            n => observation.dispatchedAt[n]! <= txnOf.get(n - 1)!.end
          );
          expect(overlapped, 'stage A of some block N+1 overlaps stage B of block N').toBe(true);
        }
      }),
      { numRuns: 100 }
    );
  }, 180000);
});
