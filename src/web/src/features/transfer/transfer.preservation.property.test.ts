/**
 * Preservation property test (bugfix spec `android-wifi-transfer-reliability`, task 3.1).
 *
 * Property 7: Preservation — healthy transfers and protocol v2.
 * For any file size from 0 to 12 MiB transferred without interruption through the fixture channel
 * pair, the receiver stores identical bytes and the transfer reaches `FILE_VERIFIED`. Every control
 * message sent on either channel parses with the unchanged `parseControl`, every `creditBytes` is
 * at most 8 MiB, and the sender never has more than 8 MiB outstanding.
 *
 * This test captures baseline behavior, so it must pass on the unfixed code.
 *
 * **Validates: Requirements 3.1, 3.2, 3.6**
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';
import { parseControl } from './protocol-types';
import { BLOCK_BYTES, CREDIT_BYTES } from './protocol-validation';
import { cleanupTransfers, fixture } from '../../../tests/unit/transfer-fixture';

const MAX_BYTES = 12 * BLOCK_BYTES;

afterEach(() => cleanupTransfers());

/** Sizes biased toward edge cases: empty, one block, block boundaries ±1, partial last blocks. */
const sizeArb = fc.oneof(
  {
    arbitrary: fc.constantFrom(
      0,
      1,
      BLOCK_BYTES - 1,
      BLOCK_BYTES,
      BLOCK_BYTES + 1,
      2 * BLOCK_BYTES,
      CREDIT_BYTES - 1,
      CREDIT_BYTES,
      CREDIT_BYTES + 1,
      MAX_BYTES - 1,
      MAX_BYTES
    ),
    weight: 3
  },
  {
    arbitrary: fc
      .tuple(fc.integer({ min: 1, max: 12 }), fc.integer({ min: -1, max: 1 }))
      .map(([blocks, delta]) => Math.min(MAX_BYTES, blocks * BLOCK_BYTES + delta)),
    weight: 2
  },
  { arbitrary: fc.integer({ min: 0, max: 3 * BLOCK_BYTES }), weight: 3 },
  { arbitrary: fc.integer({ min: 0, max: MAX_BYTES }), weight: 2 }
);

/** Deterministic, seed-dependent content, so byte equality detects reordering or offset errors. */
function pattern(size: number, seed: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (seed + i * 31 + (i >>> 10) * 7) & 0xff;
  return bytes;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return Buffer.from(a.buffer, a.byteOffset, a.length).equals(
    Buffer.from(b.buffer, b.byteOffset, b.length)
  );
}

describe('Property 7: preservation of healthy transfers and protocol v2', () => {
  it('delivers identical bytes, verifies, and keeps protocol v2 and credit bounds', async () => {
    await fc.assert(
      fc.asyncProperty(sizeArb, fc.integer({ min: 0, max: 255 }), async (size, seed) => {
        try {
          const f = fixture();
          const source = pattern(size, seed);
          const received = new Uint8Array(size);
          let writtenBytes = 0;
          const commitBlock = f.target.api.commitBlock;
          f.target.api.commitBlock = async (id, index, bytes, expected) => {
            const checkpoint = await commitBlock(id, index, bytes, expected);
            received.set(bytes, index * BLOCK_BYTES);
            writtenBytes += bytes.length;
            return checkpoint;
          };

          await f.sender.offer(new File([source], 'pattern.bin', { lastModified: 1 }));
          await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'), {
            timeout: 10000,
            interval: 5
          });

          // 3.1: identical bytes and FILE_VERIFIED.
          expect(writtenBytes).toBe(size);
          expect(sameBytes(received, source)).toBe(true);
          expect(f.target.record?.checkpoint.durableOffset).toBe(size);
          expect(f.target.record?.stage).toBe('verified');
          const receiverMessages = f.b.controls.map(raw => parseControl(raw));
          expect(receiverMessages.some(message => message.type === 'FILE_VERIFIED')).toBe(true);

          // 3.2: every control message on both channels parses with the unchanged protocol v2.
          const senderMessages = f.a.controls.map(raw => parseControl(raw));
          for (const message of [...senderMessages, ...receiverMessages]) {
            if ('creditBytes' in message) {
              expect(message.creditBytes).toBeGreaterThan(0);
              expect(message.creditBytes).toBeLessThanOrEqual(CREDIT_BYTES);
            }
          }
          const offer = senderMessages.find(message => message.type === 'FILE_OFFER');
          expect(offer && 'manifest' in offer ? offer.manifest.protocolVersion : undefined).toBe(2);

          // 3.6: the sender never has more than the 8 MiB credit window outstanding.
          expect(f.sender.metrics.maxOutstandingBytes).toBeLessThanOrEqual(CREDIT_BYTES);
        } finally {
          cleanupTransfers();
        }
      }),
      { numRuns: 100 }
    );
  }, 120000);
});
