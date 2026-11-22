import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

const CHUNK_SIZE = 1048576; // 1MB

self.onmessage = async (event: MessageEvent<{file: Blob; prefixLength: number}>) => {
  try {
    const {file, prefixLength} = event.data;
    const hasher = sha256.create();
    for (let offset = 0; offset < prefixLength; offset += CHUNK_SIZE) {
      const length = Math.min(CHUNK_SIZE, prefixLength - offset);
      const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
      hasher.update(bytes);
    }
    self.postMessage({hash: bytesToHex(hasher.digest())});
  } catch {
    self.postMessage({error: 'PREFIX_READ_FAILED'});
  }
};
