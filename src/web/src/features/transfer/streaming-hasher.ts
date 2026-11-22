import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

export interface StreamingHasher {
  update(chunk: Uint8Array): void;
  digest(): string;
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
