import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import {
  createStreamingHasher,
  createBackgroundStreamingHasher
} from '../../src/features/transfer/streaming-hasher';

describe('Streaming Hasher', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('computes exact SHA-256 matching standard crypto across chunks', () => {
    const hasher = createStreamingHasher();
    const nodeCrypto = createHash('sha256');

    const chunks = [
      new Uint8Array([1, 2, 3, 4]),
      new Uint8Array([5, 6, 7, 8]),
      new Uint8Array([9, 10, 11, 12, 13, 14, 15, 16])
    ];

    for (const chunk of chunks) {
      hasher.update(chunk);
      nodeCrypto.update(chunk);
    }

    const result = hasher.digest();
    expect(result).toBe(nodeCrypto.digest('hex'));
  });

  it('produces standard SHA-256 empty digest on empty stream (zero updates)', () => {
    const hasher = createStreamingHasher();
    const result = hasher.digest();
    expect(result).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('throws STREAMING_HASHER_FINALIZED when calling digest() twice', () => {
    const hasher = createStreamingHasher();
    hasher.update(new Uint8Array([1, 2, 3]));
    expect(hasher.digest()).toHaveLength(64);
    expect(() => hasher.digest()).toThrow('STREAMING_HASHER_FINALIZED');
  });

  it('throws STREAMING_HASHER_FINALIZED when calling update() after digest()', () => {
    const hasher = createStreamingHasher();
    hasher.update(new Uint8Array([1, 2]));
    expect(hasher.digest()).toHaveLength(64);
    expect(() => hasher.update(new Uint8Array([3]))).toThrow('STREAMING_HASHER_FINALIZED');
  });

  it('throws STREAMING_HASHER_FINALIZED when calling update() after destroy()', () => {
    const hasher = createStreamingHasher();
    hasher.destroy();
    expect(() => hasher.update(new Uint8Array([1]))).toThrow('STREAMING_HASHER_FINALIZED');
  });

  it('throws STREAMING_HASHER_FINALIZED when calling digest() after destroy()', () => {
    const hasher = createStreamingHasher();
    hasher.destroy();
    expect(() => hasher.digest()).toThrow('STREAMING_HASHER_FINALIZED');
  });

  it('is idempotent when calling destroy() multiple times (does not throw)', () => {
    const hasher = createStreamingHasher();
    expect(() => {
      hasher.destroy();
      hasher.destroy();
      hasher.destroy();
    }).not.toThrow();
  });

  it('is idempotent when calling destroy() after digest() (does not throw)', () => {
    const hasher = createStreamingHasher();
    hasher.digest();
    expect(() => {
      hasher.destroy();
    }).not.toThrow();
  });

  it('background streaming hasher delegates to Worker when available and falls back cleanly in Node', async () => {
    const fallbackHasher = createBackgroundStreamingHasher();
    const chunk = new Uint8Array([10, 20, 30, 40]);
    fallbackHasher.update(chunk);
    expect(await fallbackHasher.digest()).toBe(createHash('sha256').update(chunk).digest('hex'));
    fallbackHasher.destroy();

    const posted: unknown[] = [];
    const terminate = vi.fn();
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onmessageerror: (() => void) | null = null;
      postMessage(data: unknown) {
        posted.push(data);
        const msg = data as { op?: string };
        if (msg.op === 'digest') {
          queueMicrotask(() =>
            this.onmessage?.({ data: { kind: 'hash', hash: 'f'.repeat(64) } } as MessageEvent)
          );
        }
      }
      terminate = terminate;
    }
    vi.stubGlobal('Worker', FakeWorker);
    const workerHasher = createBackgroundStreamingHasher();
    workerHasher.update(chunk);
    expect(await workerHasher.digest()).toBe('f'.repeat(64));
    expect(posted.length).toBeGreaterThanOrEqual(2);
    workerHasher.destroy();
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('propagates worker failure on subsequent update() calls and synchronous postMessage throw', async () => {
    const instances: Array<{
      onerror: (() => void) | null;
      terminate: ReturnType<typeof vi.fn>;
    }> = [];
    let throwOnUpdate = false;
    class FailingWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminate = vi.fn();
      constructor() {
        instances.push(this);
      }
      postMessage(data: { op?: string }) {
        if (throwOnUpdate && data.op === 'chunk') {
          throw new Error('post failed');
        }
      }
    }
    vi.stubGlobal('Worker', FailingWorker);

    const h1 = createBackgroundStreamingHasher();
    instances[0]!.onerror?.();
    expect(() => h1.update(new Uint8Array([1, 2, 3]))).toThrow('HASH_WORKER_FAILED');
    expect(instances[0]!.terminate).toHaveBeenCalledOnce();

    throwOnUpdate = true;
    const h2 = createBackgroundStreamingHasher();
    expect(() => h2.update(new Uint8Array([4, 5, 6]))).toThrow('HASH_WORKER_FAILED');
    expect(instances[1]!.terminate).toHaveBeenCalledOnce();
    await expect(h2.digest()).rejects.toThrow('HASH_WORKER_FAILED');
  });

  it('bounds unacked chunks via waitForCapacity and tracks pending buffer bytes', async () => {
    const workers: Array<{
      onmessage: ((event: MessageEvent) => void) | null;
      terminate: ReturnType<typeof vi.fn>;
    }> = [];
    class DeferredAckWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminate = vi.fn();
      constructor() {
        workers.push(this);
      }
      postMessage(data: { op?: string }) {
        if (data.op === 'digest') {
          queueMicrotask(() =>
            this.onmessage?.({ data: { kind: 'hash', hash: 'a'.repeat(64) } } as MessageEvent)
          );
        }
      }
    }
    vi.stubGlobal('Worker', DeferredAckWorker);

    const observed: number[] = [];
    const hasher = createBackgroundStreamingHasher(bytes => observed.push(bytes)) as ReturnType<
      typeof createBackgroundStreamingHasher
    > & { waitForCapacity?: (signal?: AbortSignal) => Promise<void> };
    expect(hasher.waitForCapacity).toBeTypeOf('function');

    const oneMiB = new Uint8Array(1048576);
    hasher.update(oneMiB);
    hasher.update(oneMiB);
    expect(observed.at(-1)).toBe(2 * 1048576);

    let drained = false;
    const waitPromise = hasher.waitForCapacity!().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    workers[0]!.onmessage?.({ data: { kind: 'chunk-ack', bytes: 1048576 } } as MessageEvent);
    await waitPromise;
    expect(drained).toBe(true);
    expect(observed.at(-1)).toBe(1048576);

    await hasher.digest();
    expect(observed.at(-1)).toBe(0);
  });
});
