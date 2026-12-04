import { BLOCK_BYTES } from '../transfer/protocol-validation';
import type { FileManifest } from '../transfer/protocol-types';
import { directoryDestination } from './directory-destination';
import type { StoragePort } from './storage-types';

export interface LiveExportHandle {
  readonly transferId: string;
  readonly directory: FileSystemDirectoryHandle;
  readonly savedFileName: string;
  enqueueBlock(bytes: Uint8Array, onSettled?: () => void): boolean;
  finalize(signal?: AbortSignal): Promise<string>;
  abort(): Promise<void>;
}

type DirectoryWithOptionalCleanup = FileSystemDirectoryHandle & {
  queryPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
  removeEntry?(name: string): Promise<void>;
};

function mapExportError(error: unknown): string {
  const name = (error as { name?: string } | null)?.name;
  if (name === 'NotAllowedError') return 'DIRECTORY_PERMISSION_DENIED';
  if (name === 'QuotaExceededError') return 'EXPORT_QUOTA_EXCEEDED';
  if (name === 'AbortError') return 'EXPORT_CANCELLED';
  const message = (error as { message?: string } | null)?.message;
  return typeof message === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(message)
    ? message
    : 'EXPORT_FAILED';
}

export async function openLiveDirectoryExport(
  directory: FileSystemDirectoryHandle,
  manifest: FileManifest,
  durableOffset: number,
  storage?: StoragePort,
  signal?: AbortSignal
): Promise<LiveExportHandle | null> {
  if (signal?.aborted) return null;
  const dir = directory as DirectoryWithOptionalCleanup;
  let destination: FileSystemFileHandle | undefined;
  let writable: FileSystemWritableFileStream | undefined;
  let cleanupPromise: Promise<void> | undefined;
  let closingPromise: Promise<void> | undefined;
  let committed = false;

  const cleanup = () => {
    if (committed) return Promise.resolve();
    return (cleanupPromise ??= (async () => {
      if (writable) {
        const current = writable;
        writable = undefined;
        await current.abort().catch(() => {});
      }
      if (destination && typeof dir.removeEntry === 'function') {
        const name = destination.name;
        destination = undefined;
        await dir.removeEntry(name).catch(() => {});
      }
    })());
  };

  try {
    if (dir.queryPermission && (await dir.queryPermission({ mode: 'readwrite' })) !== 'granted') {
      return null;
    }
    if (signal?.aborted) return null;
    destination = await directoryDestination(directory).chooseDestination(manifest.name);
    if (signal?.aborted) {
      await cleanup();
      return null;
    }
    writable = await destination.createWritable();
    if (signal?.aborted) {
      await cleanup();
      return null;
    }

    let writtenBytes = 0;
    if (durableOffset > 0) {
      if (!storage) {
        await cleanup();
        return null;
      }
      const partial = await storage.getFile(manifest.transferId);
      if (signal?.aborted || partial.size < durableOffset) {
        await cleanup();
        return null;
      }
      for (let offset = 0; offset < durableOffset; offset += BLOCK_BYTES) {
        if (signal?.aborted) {
          await cleanup();
          return null;
        }
        const end = Math.min(durableOffset, offset + BLOCK_BYTES);
        const bytes = new Uint8Array(await partial.slice(offset, end).arrayBuffer());
        if (signal?.aborted || bytes.length !== end - offset) {
          await cleanup();
          return null;
        }
        await writable.write(bytes);
        if (signal?.aborted) {
          await cleanup();
          return null;
        }
      }
      writtenBytes = durableOffset;
    }

    const savedFileName = destination.name;
    let writeChain = Promise.resolve();
    let failed = false;
    let aborted = false;
    let finalized = false;

    const handle: LiveExportHandle = {
      transferId: manifest.transferId,
      directory,
      savedFileName,
      enqueueBlock(bytes, onSettled) {
        if (failed || aborted || finalized) {
          return false;
        }
        const copy = bytes.slice();
        const byteLength = copy.byteLength;
        writeChain = writeChain
          .then(async () => {
            if (failed || aborted || !writable) return;
            await writable.write(copy);
            writtenBytes += byteLength;
          })
          .catch(async () => {
            failed = true;
            await cleanup();
          })
          .finally(() => {
            onSettled?.();
          });
        return true;
      },
      async finalize(signal) {
        if (finalized) return savedFileName;
        await writeChain;
        if (signal?.aborted) {
          aborted = true;
          await cleanup();
          throw new Error('EXPORT_CANCELLED');
        }
        if (aborted) {
          throw new Error('EXPORT_CANCELLED');
        }
        if (failed || writtenBytes !== manifest.size || !writable) {
          await cleanup();
          throw new Error('LIVE_EXPORT_FALLBACK');
        }
        try {
          if (
            dir.queryPermission &&
            (await dir.queryPermission({ mode: 'readwrite' })) !== 'granted'
          ) {
            throw new DOMException('Directory permission revoked', 'NotAllowedError');
          }
          if (aborted) {
            await cleanup();
            throw new Error('EXPORT_CANCELLED');
          }
          const closePromise = writable.close();
          closingPromise = closePromise;
          await closePromise;
          committed = true;
          closingPromise = undefined;
          writable = undefined;
          finalized = true;
          return savedFileName;
        } catch (error) {
          closingPromise = undefined;
          await cleanup();
          throw new Error(aborted ? 'EXPORT_CANCELLED' : mapExportError(error));
        }
      },
      async abort() {
        if (committed || aborted) return;
        aborted = true;
        await writeChain.catch(() => {});
        if (closingPromise) {
          await closingPromise.catch(() => {});
          if (committed) return;
        }
        await cleanup();
      }
    };

    return handle;
  } catch {
    await cleanup();
    return null;
  }
}
