import type { HashWorkerRequest, HashWorkerResponse } from './hash-worker-protocol';

export function hashSource(
  file: Blob,
  signal: AbortSignal,
  onProgress: (bytes: number) => void,
  onBuffer: (bytes: number) => void = () => {}
): Promise<string> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./hash-worker.ts', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown, hash?: string) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', aborted);
      worker.terminate();
      onBuffer(0);
      if (error) reject(error);
      else resolve(hash!);
    };
    const aborted = () => finish(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    worker.onmessage = (event: MessageEvent<HashWorkerResponse>) => {
      if (settled) return;
      const value = event.data;
      switch (value.kind) {
        case 'buffer':
          try {
            onBuffer(value.bufferBytes);
          } catch (error) {
            finish(error);
          }
          break;
        case 'progress':
          try {
            onProgress(value.bytes);
          } catch (error) {
            finish(error);
          }
          break;
        case 'hash':
          finish(undefined, value.hash);
          break;
        case 'error':
          finish(new Error(value.error || 'SOURCE_READ_FAILED'));
          break;
      }
    };
    worker.onerror = () => finish(new Error('HASH_WORKER_FAILED'));
    worker.onmessageerror = () => finish(new Error('HASH_WORKER_FAILED'));
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) {
      aborted();
      return;
    }
    try {
      const request: HashWorkerRequest = { op: 'hashFile', file };
      worker.postMessage(request);
    } catch (error) {
      finish(error);
    }
  });
}
