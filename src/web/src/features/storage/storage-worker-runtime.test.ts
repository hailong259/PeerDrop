import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { startStorageWorker, storageErrorCode } from './storage-worker-runtime';
import { OpfsClient } from './opfs-client';
import {
  StorageError,
  type Checkpoint,
  type StorageWorkerArgs,
  type StorageWorkerOperation,
  type StorageWorkerRequest,
  type StorageWorkerResponse
} from './storage-types';
import type { FileManifest } from '../transfer/protocol-types';
import { delayByOp, storageFakes, type FakeDelay } from '../../../tests/unit/storage-fakes';

const MiB = 1048576;
const id = '0c9d8e7f-6a5b-4c3d-8e1f-2a3b4c5d6e7f';
const SIZE = 3 * MiB + MiB / 2;
const BLOCKS = 4;

function manifest(): FileManifest {
  return {
    protocolVersion: 2,
    transferId: id,
    size: SIZE,
    fastFingerprint: 'c'.repeat(64),
    integrityBlockSize: MiB,
    name: 'worker.bin',
    mimeType: '',
    lastModified: 1
  };
}

const source = (() => {
  const bytes = new Uint8Array(SIZE);
  for (let i = 0; i < SIZE; i++) bytes[i] = (i * 17 + (i >>> 20)) & 0xff;
  return bytes;
})();

function block(index: number) {
  const bytes = source.slice(index * MiB, Math.min(SIZE, (index + 1) * MiB));
  return { bytes, sha: createHash('sha256').update(bytes).digest('hex') };
}

type Scope = Parameters<typeof startStorageWorker>[0];

/** Runs the worker runtime against a fake scope and the in-memory storage fakes. */
function runtime(delay?: FakeDelay) {
  const fakes = storageFakes(delay);
  const responses: StorageWorkerResponse[] = [];
  const waiters = new Map<number, (response: StorageWorkerResponse) => void>();
  const scope: Scope = {
    onmessage: null,
    postMessage(message) {
      responses.push(message);
      if ('id' in message) waiters.get(message.id)?.(message);
    }
  };
  startStorageWorker(scope, undefined, fakes.io, fakes.journal);
  let nextId = 0;
  function send<Op extends StorageWorkerOperation>(op: Op, args: StorageWorkerArgs<Op>) {
    const requestId = ++nextId;
    const response = new Promise<StorageWorkerResponse>(resolve => waiters.set(requestId, resolve));
    scope.onmessage!({
      data: { id: requestId, op, args } as StorageWorkerRequest
    } as MessageEvent<StorageWorkerRequest>);
    return response;
  }
  const commit = (index: number, sha = block(index).sha) =>
    send('commitBlock', [id, index, block(index).bytes, sha]);
  /** Ids of request responses, in post order. */
  const order = () => responses.flatMap(r => ('id' in r ? [r.id] : []));
  return { ...fakes, send, commit, order };
}

function value<T>(response: StorageWorkerResponse) {
  if (!('id' in response) || 'error' in response)
    throw new Error(`unexpected response ${JSON.stringify(response)}`);
  return response.value as T;
}

describe('storage worker runtime', () => {
  it('starts stage A of the next block while the previous journal transaction runs', async () => {
    const { send, commit, log, journal } = runtime(delayByOp({ commitMany: 20 }));
    await send('create', [manifest()]);
    await Promise.all(Array.from({ length: BLOCKS }, (_, index) => commit(index)));
    const writeBlock1 = log.find('write', 'start').find(e => e.indexes?.includes(1));
    const journalBlock0 = log.find('commitMany').find(e => e.indexes?.includes(0));
    expect(writeBlock1!.seq).toBeLessThan(journalBlock0!.seq);
    expect(journal.commitTransactions().length).toBeLessThan(BLOCKS);
  });

  it('responds to each commit with its checkpoint, in block order', async () => {
    const { send, commit, order, files } = runtime(delayByOp({ commitMany: 5 }));
    await send('create', [manifest()]);
    const responses = await Promise.all(
      Array.from({ length: BLOCKS }, (_, index) => commit(index))
    );
    const checkpoints = responses.map(r => value<Checkpoint>(r));
    expect(checkpoints.map(c => [c.durableOffset, c.nextBlockIndex])).toEqual(
      Array.from({ length: BLOCKS }, (_, i) => [Math.min(SIZE, (i + 1) * MiB), i + 1])
    );
    for (const checkpoint of checkpoints) {
      // Timings must survive the worker boundary's structured clone.
      expect(structuredClone(checkpoint.timings)).toEqual(checkpoint.timings);
      expect(checkpoint.timings!.journalMs).toBeGreaterThanOrEqual(0);
    }
    expect(order()).toEqual([1, 2, 3, 4, 5]);
    const stored = files.get(`${id}.partial`)!.bytes();
    expect(Buffer.from(stored).equals(Buffer.from(source))).toBe(true);
  });

  it('reports a stage A error for that block and every later block', async () => {
    const { send, commit, journal } = runtime(delayByOp({ commitMany: 5 }));
    await send('create', [manifest()]);
    const [first, bad, later] = await Promise.all([
      commit(0),
      commit(1, 'f'.repeat(64)),
      commit(2)
    ]);
    expect(value<Checkpoint>(first).durableOffset).toBe(MiB);
    expect(bad).toEqual({ id: 3, error: 'BLOCK_HASH_MISMATCH' });
    expect(later).toEqual({ id: 4, error: 'BLOCK_HASH_MISMATCH' });
    expect(journal.records.get(id)?.checkpoint.nextBlockIndex).toBe(1);
  });

  it('runs a later non-commit operation after pending commits are journaled', async () => {
    const { send, commit, order, journal } = runtime(delayByOp({ commitMany: 10 }));
    await send('create', [manifest()]);
    const commits = [commit(0), commit(1), commit(2)];
    const stage = await send('setStage', [id, 'paused']);
    await Promise.all(commits);
    expect(order()).toEqual([1, 2, 3, 4, 5]);
    expect(value<{ stage: string; checkpoint: Checkpoint }>(stage)).toMatchObject({
      stage: 'paused',
      checkpoint: { durableOffset: 3 * MiB, nextBlockIndex: 3 }
    });
    expect(journal.records.get(id)?.stage).toBe('paused');
  });

  it('maps thrown values to error codes', () => {
    expect(storageErrorCode(new StorageError('PARTIAL_NOT_FOUND'))).toBe('PARTIAL_NOT_FOUND');
    expect(storageErrorCode(new DOMException('full', 'QuotaExceededError'))).toBe(
      'STORAGE_QUOTA_EXCEEDED'
    );
    expect(storageErrorCode(new DOMException('gone', 'NotFoundError'))).toBe(
      'PARTIAL_FILE_MISSING'
    );
    expect(storageErrorCode(new Error('x'))).toBe('STORAGE_FAILED');
    expect(storageErrorCode(undefined)).toBe('STORAGE_FAILED');
  });
});

/** OpfsClient over a fake Worker that structured-clones messages into the real runtime. */
function bridgedClient(delay?: FakeDelay) {
  const fakes = storageFakes(delay);
  const workers: { started: number } = { started: 0 };
  const createWorker = () => {
    let terminated = false;
    const worker = {
      onmessage: null as ((event: MessageEvent<StorageWorkerResponse>) => void) | null,
      onerror: null,
      onmessageerror: null,
      postMessage(message: StorageWorkerRequest) {
        if (terminated) return;
        const data = structuredClone(message);
        setTimeout(() => scope.onmessage?.({ data } as MessageEvent<StorageWorkerRequest>));
      },
      terminate() {
        terminated = true;
      }
    };
    const scope: Scope = {
      onmessage: null,
      postMessage(message) {
        if (terminated) return;
        const data = structuredClone(message);
        setTimeout(() => worker.onmessage?.({ data } as MessageEvent<StorageWorkerResponse>));
      }
    };
    startStorageWorker(scope, undefined, fakes.io, fakes.journal);
    workers.started++;
    return worker as unknown as Worker;
  };
  return { ...fakes, workers, client: new OpfsClient(createWorker) };
}

describe('OpfsClient with the pipelined worker runtime', () => {
  it('passes remoteActorId to storage and resolves commits with their checkpoints', async () => {
    const { client, journal } = bridgedClient(delayByOp({ commitMany: 5 }));
    const created = await client.create(manifest(), { remoteActorId: 'actor-a' });
    expect(created.remoteActorId).toBe('actor-a');
    expect(journal.records.get(id)?.remoteActorId).toBe('actor-a');
    const checkpoints = await Promise.all(
      Array.from({ length: BLOCKS }, (_, index) => {
        const { bytes, sha } = block(index);
        return client.commitBlock(id, index, bytes, sha);
      })
    );
    expect(checkpoints.map(c => c.nextBlockIndex)).toEqual([1, 2, 3, 4]);
    expect(checkpoints.every(c => typeof c.timings?.writeMs === 'number')).toBe(true);
    client.dispose();
  });

  it('rejects every pipelined commit in flight when interrupted', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const { client, log, workers } = bridgedClient(op => (op === 'commitMany' ? gate : undefined));
    await client.create(manifest());
    const commits = [0, 1, 2].map(index => {
      const { bytes, sha } = block(index);
      return client.commitBlock(id, index, bytes, sha);
    });
    const settled = commits.map(p => p.catch((error: unknown) => error));
    // Block 2's stage A finishes while block 0's journal transaction is held.
    await vi.waitFor(() =>
      expect(log.find('write', 'end').filter(e => e.indexes?.includes(2))).toHaveLength(1)
    );
    await client.interrupt(id);
    for (const error of await Promise.all(settled))
      expect(error).toEqual(new StorageError('STORAGE_INTERRUPTED'));
    expect(workers.started).toBe(2);
    release();
    client.dispose();
  });
});
