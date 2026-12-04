import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { HashWorkerRequest, HashWorkerResponse } from './hash-worker-protocol';

export interface StreamingHasher {
  update(chunk: Uint8Array): void;
  digest(): string;
  destroy(): void;
}

export const MAX_BACKGROUND_HASH_PENDING_BYTES = 2 * 1048576;

export interface AsyncStreamingHasher {
  update(chunk: Uint8Array): void;
  waitForCapacity?(signal?: AbortSignal): Promise<void>;
  digest(): Promise<string>;
  destroy(): void;
}

export function createStreamingHasher(): StreamingHasher {
  const hash = sha256.create();
  let finalized = false;

  return {
    update(chunk: Uint8Array) {
      if (finalized) throw new Error('STREAMING_HASHER_FINALIZED');
      hash.update(chunk);
    },
    digest() {
      if (finalized) throw new Error('STREAMING_HASHER_FINALIZED');
      finalized = true;
      return bytesToHex(hash.digest());
    },
    destroy() {
      if (finalized) return;
      finalized = true;
      hash.destroy();
    }
  };
}

export function createBackgroundStreamingHasher(
  onBuffer?: (bytes: number) => void
): AsyncStreamingHasher {
  if (typeof Worker === 'undefined') {
    const sync = createStreamingHasher();
    return {
      update(chunk: Uint8Array) {
        sync.update(chunk);
      },
      waitForCapacity(signal?: AbortSignal) {
        if (signal?.aborted) return Promise.reject(signal.reason);
        return Promise.resolve();
      },
      digest() {
        try {
          return Promise.resolve(sync.digest());
        } catch (error) {
          return Promise.reject(error);
        }
      },
      destroy() {
        sync.destroy();
      }
    };
  }

  const worker = new Worker(new URL('./hash-worker.ts', import.meta.url), { type: 'module' });
  let settled = false;
  let failed: Error | undefined;
  let pendingBytes = 0;
  let pendingResolve: ((hash: string) => void) | undefined;
  let pendingReject: ((error: Error) => void) | undefined;
  const waiters = new Set<() => void>();

  const notifyWaiters = () => {
    for (const check of waiters) check();
  };

  const setPending = (next: number) => {
    const clamped = Math.max(0, next);
    if (clamped !== pendingBytes) {
      pendingBytes = clamped;
      onBuffer?.(pendingBytes);
    }
    if (pendingBytes < MAX_BACKGROUND_HASH_PENDING_BYTES) notifyWaiters();
  };

  const fail = (error: Error) => {
    if (settled) return;
    failed = error;
    settled = true;
    worker.terminate();
    setPending(0);
    notifyWaiters();
    pendingReject?.(error);
  };

  const postRequest = (request: HashWorkerRequest, transfer: Transferable[] = []) => {
    try {
      worker.postMessage(request, transfer);
    } catch {
      fail(new Error('HASH_WORKER_FAILED'));
    }
  };

  worker.onmessage = (event: MessageEvent<HashWorkerResponse>) => {
    const data = event.data;
    if (data?.kind === 'chunk-ack') {
      setPending(pendingBytes - data.bytes);
    } else if (data?.kind === 'hash') {
      settled = true;
      worker.terminate();
      setPending(0);
      notifyWaiters();
      pendingResolve?.(data.hash);
    } else if (data?.kind === 'error') {
      fail(new Error(data.error));
    }
  };
  worker.onerror = () => fail(new Error('HASH_WORKER_FAILED'));
  worker.onmessageerror = () => fail(new Error('HASH_WORKER_FAILED'));
  postRequest({ op: 'init' });

  return {
    update(chunk: Uint8Array) {
      if (failed) throw failed;
      if (settled) throw new Error('STREAMING_HASHER_FINALIZED');
      const copy = chunk.slice();
      setPending(pendingBytes + copy.byteLength);
      postRequest({ op: 'chunk', buffer: copy.buffer }, [copy.buffer]);
      if (failed) throw failed;
    },
    waitForCapacity(signal?: AbortSignal) {
      if (failed) return Promise.reject(failed);
      if (settled || pendingBytes < MAX_BACKGROUND_HASH_PENDING_BYTES) return Promise.resolve();
      if (signal?.aborted) return Promise.reject(signal.reason);
      return new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          waiters.delete(check);
          signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = () => {
          cleanup();
          reject(signal?.reason ?? new Error('ABORTED'));
        };
        const check = () => {
          if (failed) {
            cleanup();
            reject(failed);
            return;
          }
          if (settled || pendingBytes < MAX_BACKGROUND_HASH_PENDING_BYTES) {
            cleanup();
            resolve();
          }
        };
        waiters.add(check);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    digest() {
      if (failed) return Promise.reject(failed);
      if (settled || pendingResolve) return Promise.reject(new Error('STREAMING_HASHER_FINALIZED'));
      return new Promise<string>((resolve, reject) => {
        pendingResolve = resolve;
        pendingReject = reject;
        postRequest({ op: 'digest' });
      });
    },
    destroy() {
      if (settled) return;
      settled = true;
      worker.terminate();
      setPending(0);
      notifyWaiters();
      pendingReject?.(new Error('STREAMING_HASHER_FINALIZED'));
    }
  };
}
