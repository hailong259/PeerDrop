import { OpfsClient } from './opfs-client';
import type { StorageCapabilities } from './storage-types';
import { StorageError } from './storage-types';
export async function detectStorageCapabilities(): Promise<StorageCapabilities> {
  let estimate: StorageEstimate = {},
    persistent = false;
  try {
    estimate = await navigator.storage.estimate();
    persistent = await navigator.storage.persisted();
    if (!persistent && navigator.storage.persist) persistent = await navigator.storage.persist();
  } catch {}
  let probe = { opfs: false, syncAccessHandle: false };
  if (
    isSecureContext &&
    typeof Worker === 'function' &&
    typeof navigator.storage?.getDirectory === 'function'
  ) {
    const client = new OpfsClient();
    try {
      probe = await client.probe();
    } catch {
    } finally {
      client.dispose();
    }
  }
  return {
    secureContext: isSecureContext,
    ...probe,
    indexedDb: typeof indexedDB !== 'undefined',
    webLocks: !!navigator.locks,
    quotaBytes: estimate.quota ?? null,
    usageBytes: estimate.usage ?? null,
    persistent
  };
}
export function requireStorageCapabilities(value: StorageCapabilities) {
  if (
    !value.secureContext ||
    !value.opfs ||
    !value.syncAccessHandle ||
    !value.indexedDb ||
    !value.webLocks
  )
    throw new StorageError('STORAGE_UNSUPPORTED');
}
