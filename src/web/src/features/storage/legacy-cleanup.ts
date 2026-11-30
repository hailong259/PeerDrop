export function cleanupLegacyStorage(): void {
  try {
    if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
      const req = indexedDB.deleteDatabase('peerdrop-kv');
      req.onerror = () => {};
      req.onblocked = () => {};
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
}
