/**
 * Fix-checking property test (bugfix spec `android-wifi-transfer-reliability`, task 10.1).
 *
 * Property 1: Fix — interrupted transfers resume from the last checkpoint.
 * For any file size from 2 to 12 MiB, any interruption after k ≥ 1 committed blocks, any cause
 * (channel replaced, channel closing during a send, session view lost), any sequence of signaling
 * authority toggles after the new channel opens, and with or without a reset of the in-memory
 * session cache, the fixed receiver sends exactly one `RESUME_OFFER` whose `durableOffset` equals
 * its last committed checkpoint. The sender sends no data frame below that offset, and the transfer
 * completes with `FILE_VERIFIED` and identical bytes. Both peers record the interruption as
 * `paused`, and the stored record never becomes `failed` or `cancelled`.
 *
 * Phase 1 runs a fixture transfer (production manifest path, `streamingOnly`) and interrupts it.
 * Phase 2 reconnects through `initializeTransferRuntime` with the harness in
 * `tests/unit/auto-resume-harness.ts`, against the same fixture storage.
 *
 * **Validates: Requirements 2.1, 2.2, 2.3, 2.4**
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';
import type { OpfsClient } from '../../features/storage/opfs-client';
import type { StoragePort } from '../../features/storage/storage-types';
import { prepareManifest } from '../../features/transfer/manifest';
import type { FileManifest } from '../../features/transfer/protocol-types';
import { SessionFileCache } from '../../features/transfer/session-file-cache';
import { actorA, cleanupTransfers, fixture } from '../../../tests/unit/transfer-fixture';
import {
  controlMessages,
  controlTypes,
  disposeReconnected,
  startReconnectedReceiver
} from '../../../tests/unit/auto-resume-harness';

const BLOCK = 1048576;
const MIN_BYTES = 2 * BLOCK;
const MAX_BYTES = 12 * BLOCK;
const CREDIT_BLOCKS = 8;

const boundary = vi.hoisted(() => ({ storage: undefined as StoragePort | undefined }));

vi.mock('../../features/storage/capabilities', () => ({
  detectStorageCapabilities: vi.fn(async () => ({
    secureContext: true,
    opfs: true,
    syncAccessHandle: true,
    indexedDb: true,
    webLocks: true,
    quotaBytes: null,
    usageBytes: null,
    persistent: true
  })),
  requireStorageCapabilities: vi.fn()
}));

vi.mock('../test-boundary', async importOriginal => {
  const actual = await importOriginal<typeof import('../test-boundary')>();
  return {
    ...actual,
    createApplicationStorageClient: vi.fn(async () => {
      const storage = boundary.storage;
      if (!storage) throw new Error('test storage not configured');
      return { ...storage, dispose: () => {} } as unknown as OpfsClient;
    })
  };
});

afterEach(() => {
  disposeReconnected();
  cleanupTransfers();
  boundary.storage = undefined;
});

type Cause = 'channel-replaced' | 'closing-send' | 'session-view-lost';

interface Scenario {
  size: number;
  seed: number;
  /** Committed blocks at the interruption, 1 ≤ k < blocks. */
  k: number;
  cause: Cause;
  /** closing-send only: the peer whose channel is `closing` when it sends. */
  closingSide: 'receiver' | 'sender';
  /** session-view-lost only: dispose the receiver runtime before or after the channel closes. */
  disposeFirst: boolean;
  initialAuthority: boolean;
  /** Authority changes after the new channel opens. Authority is set to true after the last. */
  toggles: { authority: boolean; delayMs: number }[];
  /** Round trip of the receiver's `authorizeFileOffer`, so a toggle can land mid-call. */
  authorizeLatencyMs: number;
  /** A fresh `SessionFileCache` (reload) instead of the one that outlived the old runtime. */
  cacheReset: boolean;
}

/** Sizes biased toward small files and block boundaries ±1, including partial last blocks. */
const sizeArb = fc.oneof(
  { arbitrary: fc.integer({ min: MIN_BYTES, max: 4 * BLOCK }), weight: 3 },
  {
    arbitrary: fc
      .tuple(fc.integer({ min: 2, max: 12 }), fc.integer({ min: -1, max: 1 }))
      .map(([blocks, delta]) => Math.min(MAX_BYTES, Math.max(MIN_BYTES, blocks * BLOCK + delta))),
    weight: 2
  },
  { arbitrary: fc.integer({ min: MIN_BYTES, max: MAX_BYTES }), weight: 2 }
);

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    cause: fc.constantFrom<Cause>('channel-replaced', 'closing-send', 'session-view-lost'),
    closingSide: fc.constantFrom<'receiver' | 'sender'>('receiver', 'sender')
  })
  .chain(({ cause, closingSide }) => {
    // The sender only sends on a closing channel when it is starved of credit: the 8 blocks after
    // its last ACK are in flight and at least one more block remains. That needs size > 8 MiB
    // and k ≤ blocks - 8.
    const senderStarved = cause === 'closing-send' && closingSide === 'sender';
    const sizes = senderStarved
      ? fc.integer({ min: CREDIT_BLOCKS * BLOCK + 1, max: MAX_BYTES })
      : sizeArb;
    return sizes.chain(size => {
      const blocks = Math.ceil(size / BLOCK);
      return fc.record({
        size: fc.constant(size),
        seed: fc.integer({ min: 0, max: 255 }),
        k: fc.integer({ min: 1, max: senderStarved ? blocks - CREDIT_BLOCKS : blocks - 1 }),
        cause: fc.constant(cause),
        closingSide: fc.constant(closingSide),
        disposeFirst: fc.boolean(),
        initialAuthority: fc.boolean(),
        toggles: fc.array(
          fc.record({ authority: fc.boolean(), delayMs: fc.integer({ min: 0, max: 15 }) }),
          { maxLength: 4 }
        ),
        authorizeLatencyMs: fc.integer({ min: 0, max: 6 }),
        cacheReset: fc.boolean()
      });
    });
  });

/** Deterministic, seed-dependent content, so byte equality detects reordering or offset errors. */
function pattern(size: number, seed: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (seed + i * 31 + (i >>> 10) * 7) & 0xff;
  return bytes;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return Buffer.from(a.buffer, a.byteOffset, a.length).equals(
    Buffer.from(b.buffer, b.byteOffset, b.length)
  );
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The remote sender's resume needs the full-file hash; in node use native crypto instead of JS SHA-256. */
async function remotePrepare(
  file: File,
  signal: AbortSignal,
  _onProgress: (n: number) => void
): Promise<FileManifest> {
  if (signal.aborted) throw signal.reason;
  const manifest = await prepareManifest(file);
  if (signal.aborted) throw signal.reason;
  const hash = createHash('sha256');
  for (let offset = 0; offset < file.size; offset += BLOCK) {
    if (signal.aborted) throw signal.reason;
    const chunk = new Uint8Array(await file.slice(offset, offset + BLOCK).arrayBuffer());
    hash.update(chunk);
  }
  return {
    ...manifest,
    fullFileSha256: hash.digest('hex')
  };
}

/** Byte offset of a protocol v2 data frame (header bytes 44..51, big-endian high and low words). */
function frameOffset(frame: ArrayBuffer): number {
  const view = new DataView(frame);
  return view.getUint32(44) * 0x100000000 + view.getUint32(48);
}

async function runScenario(s: Scenario) {
  const durable = s.k * BLOCK;
  const f = fixture({ streamingOnly: true });
  const source = pattern(s.size, s.seed);
  const sourceFile = new File([source], 'pattern.bin', { lastModified: 1 });
  const api = f.target.api;

  // Storage instrumentation: committed bytes, every journaled stage, and the phase-1 cut at k.
  let phase: 1 | 2 = 1;
  const received = new Uint8Array(s.size);
  let committedBytes = 0;
  const stages: string[] = [];
  const gate = deferred();
  const closingSend = s.cause === 'closing-send';
  if (!closingSend) gate.resolve();
  let lastBlockRequested = false;
  const commitBlock = api.commitBlock;
  api.commitBlock = (id, index, bytes, sha) => {
    const capture = <T>(checkpoint: T) => {
      received.set(bytes, index * BLOCK);
      committedBytes += bytes.length;
      return checkpoint;
    };
    if (phase === 2 || index < s.k - 1) return commitBlock(id, index, bytes, sha).then(capture);
    if (index === s.k - 1) {
      lastBlockRequested = true;
      return gate.promise.then(() => commitBlock(id, index, bytes, sha)).then(capture);
    }
    // Blocks after the interruption point never commit in phase 1.
    return new Promise(() => {});
  };
  const setStage = api.setStage;
  api.setStage = (id, stage) => {
    stages.push(`${phase}:${stage}`);
    return setStage(id, stage);
  };

  // The cache that outlived the previous runtime still holds files remembered for this peer.
  const survivingCache = new SessionFileCache();
  survivingCache.rememberFiles(
    actorA,
    [{ transferId: randomUUID() }],
    [new File([new Uint8Array(1)], 'other.bin')]
  );

  // Phase 1: transfer and interrupt after k committed blocks.
  void f.sender.offer(sourceFile).catch(() => {});
  const phase1 = { timeout: 5000, interval: 5 };
  let receiverDisposed = false;
  if (!closingSend) {
    await vi.waitFor(() => expect(f.target.record?.checkpoint.durableOffset).toBe(durable), phase1);
    if (s.cause === 'channel-replaced') f.a.close();
    else if (s.disposeFirst) {
      // Session view lost: the runtime is disposed without a cancel, then the connection closes.
      f.receiver.dispose();
      receiverDisposed = true;
      f.b.close();
    } else {
      f.b.close();
      f.receiver.dispose();
      receiverDisposed = true;
    }
  } else if (s.closingSide === 'receiver') {
    // The receiver's CHECKPOINT_ACK for block k-1 goes out on a closing channel.
    await vi.waitFor(() => {
      expect(lastBlockRequested).toBe(true);
      expect(f.target.record?.checkpoint.durableOffset).toBe(durable - BLOCK);
    }, phase1);
    f.b.readyState = 'closing';
    gate.resolve();
  } else {
    // The sender has used its whole credit; the ACK for block k-1 refills it and the next
    // BLOCK_BEGIN goes out on a closing channel.
    const starved = () => {
      expect(lastBlockRequested).toBe(true);
      expect(f.sender.progress?.durableOffset).toBe(durable - BLOCK);
      expect(f.sender.progress?.bytesQueued).toBe(durable - BLOCK + CREDIT_BLOCKS * BLOCK);
    };
    await vi.waitFor(starved, phase1);
    await sleep(20);
    starved();
    f.a.readyState = 'closing';
    gate.resolve();
  }

  const phase1Detail = () =>
    `phase 1: sender stage=${f.sender.progress?.stage}, receiver stage=${f.receiver.progress?.stage}, ` +
    `stored stage=${f.target.record?.stage}, stored offset=${f.target.record?.checkpoint.durableOffset}, ` +
    `journaled stages=[${stages.join(', ')}]`;
  await vi.waitFor(() => {
    expect(f.sender.progress?.stage, phase1Detail()).toBe('paused');
    if (!receiverDisposed) expect(f.receiver.progress?.stage, phase1Detail()).toBe('paused');
    expect(f.target.record?.stage, phase1Detail()).toBe('paused');
  }, phase1);
  if (receiverDisposed) {
    expect(['failed', 'cancelled'], phase1Detail()).not.toContain(f.receiver.progress?.stage);
  }
  expect(f.target.record?.checkpoint.durableOffset, phase1Detail()).toBe(durable);
  if (f.a.readyState !== 'closed') f.a.close();
  const transferId = f.target.record!.manifest.transferId;
  cleanupTransfers();

  // Phase 2: reconnect with a new channel and runtime, then toggle authority.
  phase = 2;
  const cache = s.cacheReset ? new SessionFileCache() : survivingCache;
  const frameOffsets: number[] = [];
  const reconnect = await startReconnectedReceiver(f, cache, s.initialAuthority, boundary, {
    sourceFile,
    prepare: remotePrepare,
    signaling: { authorizeLatencyMs: () => s.authorizeLatencyMs },
    onChannels: senderChannel => {
      const send = senderChannel.send.bind(senderChannel);
      senderChannel.send = data => {
        if (typeof data !== 'string') frameOffsets.push(frameOffset(data));
        send(data);
      };
    }
  });
  const { receiverChannel, remote, runtime, signaling } = reconnect;
  const setAuthority = (value: boolean) => {
    signaling.setAuthority(value);
    runtime.adapter?.batch.handleAuthorityChange();
  };
  let authority = s.initialAuthority;
  for (const toggle of s.toggles) {
    await sleep(toggle.delayMs);
    authority = toggle.authority;
    setAuthority(authority);
  }
  if (!authority) setAuthority(true);

  const detail = () =>
    `${phase1Detail()}; phase 2: remote stage=${remote.progress?.stage}, ` +
    `stored stage=${f.target.record?.stage}, stored offset=${f.target.record?.checkpoint.durableOffset}, ` +
    `RESUME_OFFER count=${controlMessages(receiverChannel, 'RESUME_OFFER').length}, ` +
    `resumeRecord attempts=[${reconnect.resumeAttempts.join(', ')}], ` +
    `resume errors=[${reconnect.resumeErrors.join(', ')}], ` +
    `remote errors=[${reconnect.remoteErrors.join(', ')}], ` +
    `receiver control types=[${controlTypes(receiverChannel).join(', ')}]`;
  await vi.waitFor(
    () => {
      expect(remote.progress?.stage, detail()).toBe('verified');
      expect(f.target.record?.stage, detail()).toBe('verified');
      expect(controlMessages(receiverChannel, 'FILE_VERIFIED'), detail()).toHaveLength(1);
    },
    { timeout: 8000, interval: 5 }
  );
  const stagesAtVerify = [...stages];

  // Exactly one RESUME_OFFER, at the last committed checkpoint, for the interrupted transfer.
  const offers = controlMessages(receiverChannel, 'RESUME_OFFER');
  expect(offers, detail()).toHaveLength(1);
  expect(offers[0]!.durableOffset, detail()).toBe(durable);
  expect(offers[0]!.manifest?.transferId, detail()).toBe(transferId);

  // The sender resumes from the checkpoint: no data frame below it.
  expect(frameOffsets.length, detail()).toBeGreaterThan(0);
  const below = frameOffsets.filter(offset => offset < durable);
  expect(below, `data frames below ${durable}; ${detail()}`).toEqual([]);

  // FILE_VERIFIED with identical bytes.
  expect(f.target.record?.checkpoint.durableOffset, detail()).toBe(s.size);
  expect(committedBytes, detail()).toBe(s.size);
  expect(sameBytes(received, source), detail()).toBe(true);

  // The interruption never journaled `failed` or `cancelled`.
  const bad = stagesAtVerify.filter(
    entry => entry.endsWith(':failed') || entry.endsWith(':cancelled')
  );
  expect(bad, detail()).toEqual([]);
}

describe('Property 1: interrupted transfers resume from the last checkpoint', () => {
  it('resumes once from the checkpoint, verifies identical bytes, and never fails or cancels', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async scenario => {
        try {
          await runScenario(scenario);
        } finally {
          disposeReconnected();
          cleanupTransfers();
          boundary.storage = undefined;
          // The mocked storage client factory records every returned client in `mock.results`,
          // and each client's `commitBlock` closure holds that run's `received` buffer (up to
          // 12 MiB). Clear the history so 100 runs do not retain ~1.2 GB and get OOM-killed.
          vi.clearAllMocks();
        }
      }),
      {
        numRuns: 100,
        // Without V8 coverage instrumentation a passing run takes ~30–35 s locally; the limit bounds CI/shrinking.
        plugins: [fc.interruptAfterTimeLimit(160000, { failOnInterrupt: true })]
      }
    );
  }, 180000);
});
