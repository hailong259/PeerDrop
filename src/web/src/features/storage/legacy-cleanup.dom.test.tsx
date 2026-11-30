import { describe, expect, it, vi } from 'vitest';
import { cleanupLegacyStorage } from './legacy-cleanup';

describe('legacy-cleanup (DOM)', () => {
  it('calls indexedDB.deleteDatabase for peerdrop-kv on startup', () => {
    const deleteDatabase = vi.fn(() => ({ onerror: null, onblocked: null }));
    vi.stubGlobal('indexedDB', { deleteDatabase });

    cleanupLegacyStorage();

    expect(deleteDatabase).toHaveBeenCalledTimes(1);
    expect(deleteDatabase).toHaveBeenCalledWith('peerdrop-kv');
    vi.unstubAllGlobals();
  });

  it('ignores errors when indexedDB is unavailable or throws', () => {
    vi.stubGlobal('indexedDB', {
      deleteDatabase: () => {
        throw new Error('SecurityError');
      }
    });
    expect(() => cleanupLegacyStorage()).not.toThrow();
    vi.unstubAllGlobals();
  });
});
