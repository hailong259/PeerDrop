import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
const READ_BYTES = 1048576;
export async function hashBlobInChunks(
  file: Blob,
  signal: AbortSignal,
  onProgress: (bytes: number) => void,
  onBuffer: (bytes: number) => void = () => {}
): Promise<string> {
  if (!Number.isSafeInteger(file.size) || file.size < 0) throw new Error('SOURCE_INVALID');
  const hash = sha256.create();
  try {
    signal.throwIfAborted();
    onProgress(0);
    for (let offset = 0; offset < file.size; offset += READ_BYTES) {
      signal.throwIfAborted();
      const end = Math.min(file.size, offset + READ_BYTES);
      const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
      onBuffer(bytes.length);
      signal.throwIfAborted();
      if (bytes.length !== end - offset) throw new Error('SOURCE_TRUNCATED');
      hash.update(bytes);
      onBuffer(0);
      onProgress(end);
    }
    signal.throwIfAborted();
    return bytesToHex(hash.digest());
  } finally {
    onBuffer(0);
    hash.destroy();
  }
}
