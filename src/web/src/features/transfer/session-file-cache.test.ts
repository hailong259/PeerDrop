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

  it('ignores empty sessionId and clears interrupted state with null or empty transferId', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    cache.rememberFiles('', [{ transferId: 't1' }], [f1]);
    expect(cache.getFile('', 't1')).toBeUndefined();

    cache.setInterrupted('', 't1');
    expect(cache.consumeInterrupted('')).toBeNull();

    cache.setInterrupted('session-1', 't1');
    cache.setInterrupted('session-1', null);
    expect(cache.consumeInterrupted('session-1')).toBeNull();

    cache.setInterrupted('session-1', 't2');
    cache.setInterrupted('session-1', '');
    expect(cache.consumeInterrupted('session-1')).toBeNull();
  });

  it('clears active files and interrupted state when clearSession is called without sessionId or with matching sessionId', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');

    cache.rememberFiles('session-1', [{ transferId: 't1' }], [f1]);
    cache.setInterrupted('session-1', 't-lost');
    cache.clearSession();
    expect(cache.getFile('session-1', 't1')).toBeUndefined();
    expect(cache.consumeInterrupted('session-1')).toBeNull();

    cache.rememberFiles('session-1', [{ transferId: 't1' }], [f1]);
    cache.setInterrupted('session-1', 't-lost');
    cache.clearSession('session-1');
    expect(cache.getFile('session-1', 't1')).toBeUndefined();
    expect(cache.consumeInterrupted('session-1')).toBeNull();
  });

  it('preserves active session files and interruptedId when clearSession is called with another sessionId', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');

    cache.rememberFiles('session-1', [{ transferId: 't1' }], [f1]);
    cache.setInterrupted('session-1', 't-lost');

    cache.clearSession('other');
    expect(cache.getFile('session-1', 't1')).toBe(f1);
    expect(cache.consumeInterrupted('session-1')).toBe('t-lost');
  });

  it('preserves active session files and interruptedId when clearSession is called with empty string', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');

    cache.rememberFiles('session-1', [{ transferId: 't1' }], [f1]);
    cache.setInterrupted('session-1', 't-lost');

    cache.clearSession('');
    expect(cache.getFile('session-1', 't1')).toBe(f1);
    expect(cache.consumeInterrupted('session-1')).toBe('t-lost');
  });

  it('preserves active session files and interruptedId when setInterrupted is called with null or empty transferId for another session', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');

    cache.rememberFiles('session-1', [{ transferId: 't1' }], [f1]);
    cache.setInterrupted('session-1', 't-lost');

    cache.setInterrupted('other', null);
    cache.setInterrupted('other', '');

    expect(cache.getFile('session-1', 't1')).toBe(f1);
    expect(cache.consumeInterrupted('session-1')).toBe('t-lost');
  });

  it('clears both prior files and prior interruptedId when switching sessionId via rememberFiles or setInterrupted', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');

    cache.rememberFiles('session-1', [{ transferId: 't1' }], [f1]);
    cache.setInterrupted('session-1', 't-lost-1');
    cache.rememberFiles('session-2', [{ transferId: 't2' }], [f2]);
    expect(cache.getFile('session-1', 't1')).toBeUndefined();
    expect(cache.consumeInterrupted('session-1')).toBeNull();
    expect(cache.consumeInterrupted('session-2')).toBeNull();
    expect(cache.getFile('session-2', 't2')).toBe(f2);

    cache.setInterrupted('session-2', 't-lost-2');
    cache.setInterrupted('session-3', 't-lost-3');
    expect(cache.getFile('session-2', 't2')).toBeUndefined();
    expect(cache.consumeInterrupted('session-2')).toBeNull();
    expect(cache.consumeInterrupted('session-3')).toBe('t-lost-3');
  });

  it('does not overwrite or clear an active session when empty sessionId is passed to rememberFiles or setInterrupted', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');

    cache.rememberFiles('session-1', [{ transferId: 't1' }], [f1]);
    cache.setInterrupted('session-1', 't-lost');

    cache.rememberFiles('', [{ transferId: 't1' }, { transferId: 't2' }], [f2, f2]);
    cache.setInterrupted('', 't-other');

    expect(cache.getFile('session-1', 't1')).toBe(f1);
    expect(cache.getFile('session-1', 't2')).toBeUndefined();
    expect(cache.consumeInterrupted('session-1')).toBe('t-lost');
  });

  it('ignores falsy transferId in rememberFiles and getFile', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');

    cache.rememberFiles('session-1', [{ transferId: '' }, { transferId: 't2' }], [f1, f2]);
    expect(cache.getFile('session-1', '')).toBeUndefined();
    expect(cache.getFile('session-1', 't2')).toBe(f2);
  });

  it('accumulates files across rememberFiles calls, preserves files on consumeInterrupted, returns undefined for unknown transferId, and handles mismatched lengths', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');
    const f3 = new File(['ghi'], 'c.txt');

    cache.rememberFiles('session-1', [{ transferId: 't1' }], [f1]);
    cache.rememberFiles('session-1', [{ transferId: 't2' }, { transferId: 't3' }], [f2]);
    cache.rememberFiles('session-1', [{ transferId: 't4' }], [f3, f1]);

    expect(cache.getFile('session-1', 't1')).toBe(f1);
    expect(cache.getFile('session-1', 't2')).toBe(f2);
    expect(cache.getFile('session-1', 't3')).toBeUndefined();
    expect(cache.getFile('session-1', 't4')).toBe(f3);
    expect(cache.getFile('session-1', 'unknown')).toBeUndefined();

    cache.setInterrupted('session-1', 't1');
    expect(cache.consumeInterrupted('session-1')).toBe('t1');
    expect(cache.getFile('session-1', 't1')).toBe(f1);
    expect(cache.getFile('session-1', 't2')).toBe(f2);
    expect(cache.getFile('session-1', 't4')).toBe(f3);
  });

  it('tracks receiveDirectory scoped per sessionId and clears on session change or clearSession', () => {
    const cache = new SessionFileCache();
    const dirA = { kind: 'directory', name: 'DirA' } as unknown as FileSystemDirectoryHandle;
    const dirB = { kind: 'directory', name: 'DirB' } as unknown as FileSystemDirectoryHandle;

    cache.setReceiveDirectory('', dirA);
    expect(cache.getReceiveDirectory('')).toBeNull();

    cache.setReceiveDirectory('session-1', dirA);
    expect(cache.getReceiveDirectory('session-1')).toBe(dirA);
    expect(cache.getReceiveDirectory('session-2')).toBeNull();

    // Clearing or setting null for another session preserves active session directory
    cache.setReceiveDirectory('other', null);
    cache.clearSession('other');
    expect(cache.getReceiveDirectory('session-1')).toBe(dirA);

    // Switching sessions via setReceiveDirectory or rememberFiles clears prior directory
    cache.setReceiveDirectory('session-2', dirB);
    expect(cache.getReceiveDirectory('session-1')).toBeNull();
    expect(cache.getReceiveDirectory('session-2')).toBe(dirB);

    cache.setReceiveDirectory('session-2', null);
    expect(cache.getReceiveDirectory('session-2')).toBeNull();

    cache.setReceiveDirectory('session-2', dirB);
    cache.clearSession('session-2');
    expect(cache.getReceiveDirectory('session-2')).toBeNull();
  });
});
