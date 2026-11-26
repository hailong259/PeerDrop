import type { LockedFile, StorageIo } from './storage-types';
import { StorageError } from './storage-types';
interface SyncHandle {
  read(bytes: Uint8Array, options: { at: number }): number;
  write(bytes: Uint8Array, options: { at: number }): number;
  flush(): void;
  truncate(size: number): void;
  getSize(): number;
  close(): void;
}
type SyncFileHandle = FileSystemFileHandle & { createSyncAccessHandle(): Promise<SyncHandle> };
export function browserStorageIo(): StorageIo {
  const directory = () =>
    navigator.storage
      .getDirectory()
      .then(root => root.getDirectoryHandle('peerdrop-v1', { create: true }));
  return {
    async open(id, locator, create) {
      if (!navigator.locks) throw new StorageError('STORAGE_UNSUPPORTED');
      return new Promise<LockedFile>((resolve, reject) => {
        const lockDone = navigator.locks.request(
          `peerdrop-transfer:${id}`,
          { ifAvailable: true },
          async lock => {
            if (!lock) {
              reject(new StorageError('STORAGE_LOCKED'));
              return;
            }
            let handle: SyncHandle | undefined;
            let released = false;
            let release!: () => void;
            const held = new Promise<void>(done => (release = done));
            const closeHandle = () => {
              const current = handle;
              handle = undefined;
              current?.close();
            };
            try {
              const file = (await (
                await directory()
              ).getFileHandle(locator, { create })) as SyncFileHandle;
              if (typeof file.createSyncAccessHandle !== 'function')
                throw new StorageError('STORAGE_UNSUPPORTED');
              handle = await file.createSyncAccessHandle();
              const access = async () => {
                if (released) throw new StorageError('STORAGE_CLOSED');
                return (handle ??= await file.createSyncAccessHandle());
              };
              resolve({
                read: async (bytes, offset) => (await access()).read(bytes, { at: offset }),
                write: async (bytes, offset) => (await access()).write(bytes, { at: offset }),
                flush: async () => (await access()).flush(),
                size: async () => (await access()).getSize(),
                truncate: async size => (await access()).truncate(size),
                closeHandle,
                snapshot: async () => {
                  if (released) throw new StorageError('STORAGE_CLOSED');
                  if (handle) handle.flush();
                  closeHandle();
                  return file.getFile();
                },
                release: async () => {
                  if (released) return;
                  released = true;
                  try {
                    closeHandle();
                  } finally {
                    release();
                    await lockDone;
                  }
                }
              });
              await held;
            } catch (error) {
              reject(error);
            } finally {
              closeHandle();
            }
          }
        );
        void lockDone.catch(reject);
      });
    },
    async remove(locator) {
      try {
        await (await directory()).removeEntry(locator);
      } catch (error) {
        if ((error as Error).name !== 'NotFoundError') throw error;
      }
    }
  };
}
export async function probeSyncStorage(): Promise<{ opfs: boolean; syncAccessHandle: boolean }> {
  const name = `peerdrop-probe-${crypto.randomUUID()}`;
  let root: FileSystemDirectoryHandle | undefined;
  try {
    root = await navigator.storage.getDirectory();
    const file = (await root.getFileHandle(name, { create: true })) as SyncFileHandle;
    if (typeof file.createSyncAccessHandle !== 'function')
      return { opfs: true, syncAccessHandle: false };
    const handle = await file.createSyncAccessHandle();
    try {
      handle.flush();
    } finally {
      handle.close();
    }
    return { opfs: true, syncAccessHandle: true };
  } catch {
    return { opfs: !!root, syncAccessHandle: false };
  } finally {
    if (root) await root.removeEntry(name).catch(() => {});
  }
}
