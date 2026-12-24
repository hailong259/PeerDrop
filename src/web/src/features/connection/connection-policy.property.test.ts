/**
 * Property test (bugfix spec `android-wifi-transfer-reliability`, task 8.2).
 *
 * Property 4: Reconnect backoff schedule.
 * For any attempt index n >= 0, `reconnectDelay(n, true)` is <= 1000 ms for n = 0, non-decreasing
 * in n, and <= 30000 ms. `reconnectDelay(n, false)` equals `[8000, 15000, 30000][min(n, 2)]`.
 *
 * **Validates: Requirements 2.5, 3.7**
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { reconnectDelay } from './connection-policy';

const ORIGINAL_DELAYS = [8000, 15000, 30000] as const;
const attemptArb = fc.oneof(
  fc.nat({ max: 20 }),
  fc.nat(),
  fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER })
);

describe('reconnectDelay (Property 4)', () => {
  it('follows the interrupted and original schedules for any attempt index', async () => {
    await fc.assert(
      fc.property(attemptArb, attemptArb, fc.boolean(), (x, y, interrupted) => {
        const [a, b] = x <= y ? [x, y] : [y, x];
        const delayA = reconnectDelay(a, interrupted);
        expect(delayA).toBeGreaterThan(0);
        expect(delayA).toBeLessThanOrEqual(reconnectDelay(b, interrupted));
        if (interrupted) {
          expect(reconnectDelay(0, true)).toBeLessThanOrEqual(1000);
          expect(reconnectDelay(b, true)).toBeLessThanOrEqual(30000);
        } else {
          expect(delayA).toBe(ORIGINAL_DELAYS[Math.min(a, 2)]);
          expect(reconnectDelay(b, false)).toBe(ORIGINAL_DELAYS[Math.min(b, 2)]);
        }
      }),
      { numRuns: 100 }
    );
  });

  it('treats negative and non-finite attempts as attempt 0', async () => {
    const invalidArb = fc.oneof(
      fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
      fc.double({ max: -Number.MIN_VALUE, noNaN: true })
    );
    await fc.assert(
      fc.property(invalidArb, fc.boolean(), (attempt, interrupted) => {
        expect(reconnectDelay(attempt, interrupted)).toBe(reconnectDelay(0, interrupted));
      }),
      { numRuns: 100 }
    );
  });
});
