import {describe, it, expect} from 'vitest';
import {createHash} from 'node:crypto';
import {createStreamingHasher} from '../../src/features/transfer/streaming-hasher';

describe('Streaming Hasher', () => {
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

  it('allows safe reuse prevention after digest', () => {
    const hasher = createStreamingHasher();
    hasher.update(new Uint8Array([1, 2]));
    expect(hasher.digest()).toHaveLength(64);
    expect(() => hasher.update(new Uint8Array([3]))).toThrow('STREAMING_HASHER_FINALIZED');
  });
});
