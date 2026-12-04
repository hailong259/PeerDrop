import { hashBlobInChunks } from './hash-core';
import type { HashWorkerRequest, HashWorkerResponse } from './hash-worker-protocol';
import { createStreamingHasher, type StreamingHasher } from './streaming-hasher';

let streamHasher: StreamingHasher | undefined;

function post(message: HashWorkerResponse): void {
  self.postMessage(message);
}

self.onmessage = async (event: MessageEvent<HashWorkerRequest>) => {
  const data = event.data;
  if (!data) return;

  switch (data.op) {
    case 'init':
      streamHasher?.destroy();
      streamHasher = createStreamingHasher();
      return;
    case 'chunk':
      try {
        if (!streamHasher) streamHasher = createStreamingHasher();
        const bytes = data.buffer.byteLength;
        streamHasher.update(new Uint8Array(data.buffer));
        post({ kind: 'chunk-ack', bytes });
      } catch {
        post({ kind: 'error', error: 'STREAM_HASH_FAILED' });
      }
      return;
    case 'digest':
      try {
        if (!streamHasher) streamHasher = createStreamingHasher();
        const hash = streamHasher.digest();
        streamHasher = undefined;
        post({ kind: 'hash', hash });
      } catch {
        post({ kind: 'error', error: 'STREAM_HASH_FAILED' });
      }
      return;
    case 'hashFile':
      try {
        const hash = await hashBlobInChunks(
          data.file,
          new AbortController().signal,
          bytes => post({ kind: 'progress', bytes }),
          bufferBytes => post({ kind: 'buffer', bufferBytes })
        );
        post({ kind: 'hash', hash });
      } catch {
        post({ kind: 'error', error: 'SOURCE_READ_FAILED' });
      }
      return;
  }
};
