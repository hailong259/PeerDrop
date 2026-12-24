import { describe, expect, it } from 'vitest';
import { reconnectDelay } from './connection-policy';

describe('reconnectDelay', () => {
  it('uses the fast schedule while a transfer is interrupted', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 50].map(n => reconnectDelay(n, true))).toEqual([
      500, 2000, 5000, 10000, 20000, 30000, 30000, 30000
    ]);
  });

  it('keeps the 8 s, 15 s, 30 s schedule when nothing is interrupted', () => {
    expect([0, 1, 2, 3, 50].map(n => reconnectDelay(n, false))).toEqual([
      8000, 15000, 30000, 30000, 30000
    ]);
  });

  it('treats negative and non-finite attempts as the first attempt', () => {
    for (const attempt of [-1, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]) {
      expect(reconnectDelay(attempt, true)).toBe(500);
      expect(reconnectDelay(attempt, false)).toBe(8000);
    }
  });
});
