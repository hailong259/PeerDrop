/**
 * Property test (bugfix spec `android-wifi-transfer-reliability`, task 8.2).
 *
 * Property 4: Reconnect backoff schedule.
 * For any attempt index n >= 0 and any jitter sample r in [0, 1): every delay is >= 500 ms and
 * <= 30000 ms; `reconnectDelay(0, true, r)` is <= 1000 ms; at a fixed r the delay is
 * non-decreasing in n; and `reconnectDelay(n, false, r)` equals the default schedule
 * `[1200, 4000, 10000, 20000, 30000][min(n, 4)]` with ±20% jitter, floored at 500 ms and capped
 * at 30000 ms (the default schedule from main supersedes the original 8/15/30 s baseline).
 *
 * **Validates: Requirements 2.5, 3.7**
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { reconnectDelay } from './connection-policy';

const DEFAULT_DELAYS = [1200, 4000, 10000, 20000, 30000] as const;
const attemptArb = fc.oneof(
  fc.nat({ max: 20 }),
  fc.nat(),
  fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER })
);
const randomArb = fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true });

const jittered = (base: number, r: number) =>
  Math.min(30000, Math.max(500, Math.round(base * (0.8 + r * 0.4))));

describe('reconnectDelay (Property 4)', () => {
  it('follows the interrupted and default schedules for any attempt index', async () => {
    await fc.assert(
      fc.property(attemptArb, attemptArb, fc.boolean(), randomArb, (x, y, interrupted, r) => {
        const random = () => r;
        const [a, b] = x <= y ? [x, y] : [y, x];
        const delayA = reconnectDelay(a, interrupted, random);
        const delayB = reconnectDelay(b, interrupted, random);
        for (const delay of [delayA, delayB]) {
          expect(delay).toBeGreaterThanOrEqual(500);
          expect(delay).toBeLessThanOrEqual(30000);
        }
        expect(delayA).toBeLessThanOrEqual(delayB);
        expect(reconnectDelay(0, true, random)).toBeLessThanOrEqual(1000);
        if (!interrupted) {
          expect(delayA).toBe(jittered(DEFAULT_DELAYS[Math.min(a, 4)]!, r));
          expect(delayB).toBe(jittered(DEFAULT_DELAYS[Math.min(b, 4)]!, r));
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
      fc.property(invalidArb, fc.boolean(), randomArb, (attempt, interrupted, r) => {
        const random = () => r;
        expect(reconnectDelay(attempt, interrupted, random)).toBe(
          reconnectDelay(0, interrupted, random)
        );
      }),
      { numRuns: 100 }
    );
  });
});
