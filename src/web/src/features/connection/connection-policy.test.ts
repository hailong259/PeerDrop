import { describe, expect, it } from 'vitest';
import { reconnectDelay } from './connection-policy';

const midpoint = () => 0.5;

describe('reconnectDelay', () => {
  it('uses the fast schedule while a transfer is interrupted', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 50].map(n => reconnectDelay(n, true, midpoint))).toEqual([
      500, 2000, 5000, 10000, 20000, 30000, 30000, 30000
    ]);
  });

  it('uses the default 1.2 s, 4 s, 10 s, 20 s, 30 s schedule when nothing is interrupted', () => {
    expect([0, 1, 2, 3, 4, 50].map(n => reconnectDelay(n, false, midpoint))).toEqual([
      1200, 4000, 10000, 20000, 30000, 30000
    ]);
  });

  it('applies ±20% jitter with a 500 ms floor and a 30 s ceiling', () => {
    expect(reconnectDelay(0, false, () => 0)).toBe(960);
    expect(reconnectDelay(0, false, () => 0.999999)).toBe(1440);
    expect(reconnectDelay(0, true, () => 0)).toBe(500);
    expect(reconnectDelay(0, true, () => 0.999999)).toBe(600);
    expect(reconnectDelay(10, true, () => 0.999999)).toBe(30000);
    expect(reconnectDelay(10, false, () => 0)).toBe(24000);
  });

  it('treats negative and non-finite attempts as the first attempt', () => {
    for (const attempt of [-1, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]) {
      expect(reconnectDelay(attempt, true, midpoint)).toBe(500);
      expect(reconnectDelay(attempt, false, midpoint)).toBe(1200);
    }
  });
});
