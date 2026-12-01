import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { HashWorkerRequest, HashWorkerResponse } from './hash-worker-protocol';

export interface StreamingHasher {
  update(chunk: Uint8Array): void;
  digest(): string;
  destroy(): void;
}

export interface AsyncStreamingHasher {
  update(chunk: Uint8Array): void;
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

export function createBackgroundStreamingHasher(): AsyncStreamingHasher {
  if (typeof Worker === 'undefined') {
    const sync = createStreamingHasher();
    return {
      update(chunk: Uint8Array) {
        sync.update(chunk);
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
  let pendingResolve: ((hash: string) => void) | undefined;
  let pendingReject: ((error: Error) => void) | undefined;

  const fail = (error: Error) => {
    if (settled) return;
    failed = error;
    settled = true;
    worker.terminate();
    pendingReject?.(error);
  };

  const postRequest = (request: HashWorkerRequest, transfer: Transferable[] = []) => {
    worker.postMessage(request, transfer);
  };

  worker.onmessage = (event: MessageEvent<HashWorkerResponse>) => {
    const data = event.data;
    if (data?.kind === 'hash') {
      settled = true;
      worker.terminate();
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
      if (settled) throw new Error('STREAMING_HASHER_FINALIZED');
      const copy = chunk.slice();
      postRequest({ op: 'chunk', buffer: copy.buffer }, [copy.buffer]);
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
      pendingReject?.(new Error('STREAMING_HASHER_FINALIZED'));
    }
  };
}
