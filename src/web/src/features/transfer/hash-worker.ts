import { hashBlobInChunks } from './hash-core';
import { createStreamingHasher, type StreamingHasher } from './streaming-hasher';
let streamHasher: StreamingHasher | undefined;
self.onmessage = async (
  event: MessageEvent<{ file?: Blob; op?: 'init' | 'chunk' | 'digest'; buffer?: ArrayBuffer }>
) => {
  const data = event.data;
  if (data?.op === 'init') {
    streamHasher?.destroy();
    streamHasher = createStreamingHasher();
    return;
  }
  if (data?.op === 'chunk') {
    try {
      if (!streamHasher) streamHasher = createStreamingHasher();
      if (data.buffer) streamHasher.update(new Uint8Array(data.buffer));
    } catch {
      self.postMessage({ error: 'STREAM_HASH_FAILED' });
    }
    return;
  }
  if (data?.op === 'digest') {
    try {
      if (!streamHasher) streamHasher = createStreamingHasher();
      const hash = streamHasher.digest();
      streamHasher = undefined;
      self.postMessage({ hash });
    } catch {
      self.postMessage({ error: 'STREAM_HASH_FAILED' });
    }
    return;
  }
  try {
    const hash = await hashBlobInChunks(
      data.file!,
      new AbortController().signal,
      bytes => self.postMessage({ bytes }),
      bufferBytes => self.postMessage({ bufferBytes })
    );
    self.postMessage({ hash });
  } catch {
    self.postMessage({ error: 'SOURCE_READ_FAILED' });
  }
};
