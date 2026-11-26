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
    worker.onmessage = event => {
      if (settled) return;
      const value = event.data;
      if (typeof value.bufferBytes === 'number') {
        try {
          onBuffer(value.bufferBytes);
        } catch (error) {
          finish(error);
        }
      } else if (typeof value.bytes === 'number') {
        try {
          onProgress(value.bytes);
        } catch (error) {
          finish(error);
        }
      } else if (typeof value.hash === 'string') finish(undefined, value.hash);
      else finish(new Error('SOURCE_READ_FAILED'));
    };
    worker.onerror = () => finish(new Error('HASH_WORKER_FAILED'));
    worker.onmessageerror = () => finish(new Error('HASH_WORKER_FAILED'));
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) {
      aborted();
      return;
    }
    try {
      worker.postMessage({ file });
    } catch (error) {
      finish(error);
    }
  });
}
