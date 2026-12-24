import { describe, it, expect } from 'vitest';
import { SessionFileCache } from './session-file-cache';

describe('SessionFileCache', () => {
  it('stores and retrieves files scoped by remote actor and clears on actor change', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');

    cache.rememberFiles('actor-1', [{ transferId: 't1' }, { transferId: 't2' }], [f1, f2]);
    expect(cache.getFile('actor-1', 't1')).toBe(f1);
    expect(cache.getFile('actor-1', 't2')).toBe(f2);
    expect(cache.getFile('actor-2', 't1')).toBeUndefined();

    // Remembering files for another remote actor drops the previous actor's RAM references
    cache.rememberFiles('actor-2', [{ transferId: 't3' }], [f1]);
    expect(cache.getFile('actor-1', 't1')).toBeUndefined();
    expect(cache.getFile('actor-2', 't3')).toBe(f1);
  });

  it('keeps files for the same remote actor across repeated calls (re-pair with the same peer)', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const dir = { kind: 'directory', name: 'Dir' } as unknown as FileSystemDirectoryHandle;

    cache.rememberFiles('actor-1', [{ transferId: 't1' }], [f1]);
    cache.setReceiveDirectory('actor-1', dir);
    cache.rememberFiles('actor-1', [], []);
    expect(cache.getFile('actor-1', 't1')).toBe(f1);
    expect(cache.getReceiveDirectory('actor-1')).toBe(dir);
  });

  it('ignores an empty remote actor ID', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    cache.rememberFiles('', [{ transferId: 't1' }], [f1]);
    expect(cache.getFile('', 't1')).toBeUndefined();
  });

  it('clears files and the receive directory on clear()', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const dir = { kind: 'directory', name: 'Dir' } as unknown as FileSystemDirectoryHandle;

    cache.rememberFiles('actor-1', [{ transferId: 't1' }], [f1]);
    cache.setReceiveDirectory('actor-1', dir);
    cache.clear();
    expect(cache.getFile('actor-1', 't1')).toBeUndefined();
    expect(cache.getReceiveDirectory('actor-1')).toBeNull();
  });

  it('does not overwrite or clear the active actor when an empty actor ID is passed', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');

    cache.rememberFiles('actor-1', [{ transferId: 't1' }], [f1]);
    cache.rememberFiles('', [{ transferId: 't1' }, { transferId: 't2' }], [f2, f2]);

    expect(cache.getFile('actor-1', 't1')).toBe(f1);
    expect(cache.getFile('actor-1', 't2')).toBeUndefined();
  });

  it('ignores falsy transferId in rememberFiles and getFile', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');

    cache.rememberFiles('actor-1', [{ transferId: '' }, { transferId: 't2' }], [f1, f2]);
    expect(cache.getFile('actor-1', '')).toBeUndefined();
    expect(cache.getFile('actor-1', 't2')).toBe(f2);
  });

  it('accumulates files across rememberFiles calls, returns undefined for unknown transferId, and handles mismatched lengths', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');
    const f3 = new File(['ghi'], 'c.txt');

    cache.rememberFiles('actor-1', [{ transferId: 't1' }], [f1]);
    cache.rememberFiles('actor-1', [{ transferId: 't2' }, { transferId: 't3' }], [f2]);
    cache.rememberFiles('actor-1', [{ transferId: 't4' }], [f3, f1]);

    expect(cache.getFile('actor-1', 't1')).toBe(f1);
    expect(cache.getFile('actor-1', 't2')).toBe(f2);
    expect(cache.getFile('actor-1', 't3')).toBeUndefined();
    expect(cache.getFile('actor-1', 't4')).toBe(f3);
    expect(cache.getFile('actor-1', 'unknown')).toBeUndefined();
  });

  it('tracks receiveDirectory scoped per remote actor and clears on actor change or clear()', () => {
    const cache = new SessionFileCache();
    const dirA = { kind: 'directory', name: 'DirA' } as unknown as FileSystemDirectoryHandle;
    const dirB = { kind: 'directory', name: 'DirB' } as unknown as FileSystemDirectoryHandle;

    cache.setReceiveDirectory('', dirA);
    expect(cache.getReceiveDirectory('')).toBeNull();

    cache.setReceiveDirectory('actor-1', dirA);
    expect(cache.getReceiveDirectory('actor-1')).toBe(dirA);
    expect(cache.getReceiveDirectory('actor-2')).toBeNull();

    // Setting null for another actor preserves the active actor's directory
    cache.setReceiveDirectory('other', null);
    expect(cache.getReceiveDirectory('actor-1')).toBe(dirA);

    // Switching actors via setReceiveDirectory clears the prior directory
    cache.setReceiveDirectory('actor-2', dirB);
    expect(cache.getReceiveDirectory('actor-1')).toBeNull();
    expect(cache.getReceiveDirectory('actor-2')).toBe(dirB);

    cache.setReceiveDirectory('actor-2', null);
    expect(cache.getReceiveDirectory('actor-2')).toBeNull();

    cache.setReceiveDirectory('actor-2', dirB);
    cache.clear();
    expect(cache.getReceiveDirectory('actor-2')).toBeNull();
  });
});
