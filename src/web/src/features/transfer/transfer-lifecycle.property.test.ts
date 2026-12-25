/**
 * Property test (bugfix spec `android-wifi-transfer-reliability`, task 6.2).
 *
 * Property 3: Transport-loss classification.
 * For any failure code and any channel `readyState`, `classifyStop(code, readyState)` returns
 * `paused` when the code is a transport-loss code or `readyState !== 'open'`. Otherwise it returns
 * `failed` with the original code unchanged.
 *
 * **Validates: Requirements 2.4**
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { classifyStop, TRANSPORT_LOSS_CODES } from './transfer-lifecycle';

const codeArb = fc.oneof(
  fc.constantFrom(...TRANSPORT_LOSS_CODES),
  fc.constantFrom(
    'BLOCK_HASH_MISMATCH',
    'STORAGE_FAILED',
    'STORAGE_WRITE_FAILED',
    'PROTOCOL_INVALID',
    'FILE_HASH_MISMATCH',
    'PERMIT_INVALID',
    'RELAY_LIMIT_EXCEEDED',
    'USER_REJECTED'
  ),
  fc.stringMatching(/^[A-Z][A-Z0-9_]{0,63}$/),
  fc.string()
);

const readyStateArb = fc.oneof(
  fc.constantFrom('connecting', 'open', 'closing', 'closed'),
  fc.string()
);

describe('classifyStop (Property 3)', () => {
  it('pauses on transport loss or a non-open channel, otherwise fails with the same code', async () => {
    await fc.assert(
      fc.property(codeArb, readyStateArb, (code, readyState) => {
        const result = classifyStop(code, readyState);
        expect(classifyStop(code, readyState)).toEqual(result);
        if (TRANSPORT_LOSS_CODES.has(code) || readyState !== 'open') {
          expect(result).toEqual({ stage: 'paused' });
        } else {
          expect(result).toEqual({ stage: 'failed', code });
          if (result.stage === 'failed') expect(result.code).toBe(code);
        }
      }),
      { numRuns: 100 }
    );
  });
});
