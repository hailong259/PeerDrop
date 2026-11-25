import { describe, it, expect } from 'vitest';
import { SessionFileCache } from './session-file-cache';

describe('SessionFileCache', () => {
  it('stores and retrieves files scoped by sessionId and clears on session change', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');

    cache.rememberFiles('session-1', [{ transferId: 't1' }, { transferId: 't2' }], [f1, f2]);
    expect(cache.getFile('session-1', 't1')).toBe(f1);
    expect(cache.getFile('session-1', 't2')).toBe(f2);
    expect(cache.getFile('session-2', 't1')).toBeUndefined();

    // Remembering files for a new session automatically clears previous session RAM references
    cache.rememberFiles('session-2', [{ transferId: 't3' }], [f1]);
    expect(cache.getFile('session-1', 't1')).toBeUndefined();
    expect(cache.getFile('session-2', 't3')).toBe(f1);
  });

  it('tracks and consumes interruptedTransferId per session for Tier-1 auto-resume', () => {
    const cache = new SessionFileCache();
    cache.setInterrupted('session-1', 't-lost');
    expect(cache.consumeInterrupted('session-2')).toBeNull();
    expect(cache.consumeInterrupted('session-1')).toBe('t-lost');
    expect(cache.consumeInterrupted('session-1')).toBeNull();

    cache.setInterrupted('session-1', 't-lost-2');
    cache.clearSession('session-1');
    expect(cache.consumeInterrupted('session-1')).toBeNull();
  });

  it('ignores empty sessionId and clears interrupted state with null', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    cache.rememberFiles('', [{ transferId: 't1' }], [f1]);
    expect(cache.getFile('', 't1')).toBeUndefined();

    cache.setInterrupted('', 't1');
    expect(cache.consumeInterrupted('')).toBeNull();

    cache.setInterrupted('session-1', 't1');
    cache.setInterrupted('session-1', null);
    expect(cache.consumeInterrupted('session-1')).toBeNull();
  });
});
