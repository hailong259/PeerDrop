import type { NativeExportPort } from '../../src/features/storage/export';
export type SandboxMode = 'sandbox' | 'cancel' | 'quota' | 'close-fail';
let lastDestination: FileSystemFileHandle | undefined, collectionUrl: string | undefined;
export function rememberSandboxDestination(handle: FileSystemFileHandle) {
  lastDestination = handle;
}
export function sandboxNativePort(mode: SandboxMode): NativeExportPort {
  return {
    async chooseDestination() {
      if (mode === 'cancel') throw new DOMException('Injected picker cancellation', 'AbortError');
      const root = await navigator.storage.getDirectory(),
        dir = await root.getDirectoryHandle('peerdrop-export-sandbox', { create: true });
      const handle = await dir.getFileHandle(crypto.randomUUID() + '.bin', { create: true });
      lastDestination = handle;
      if (mode === 'sandbox') return handle;
      return new Proxy(handle, {
        get(target, key) {
          if (key === 'createWritable')
            return async () => {
              const writable = await target.createWritable();
              return {
                write: async (bytes: Uint8Array) => {
                  await writable.write(bytes as Uint8Array<ArrayBuffer>);
                  if (mode === 'quota')
                    throw new DOMException('Injected destination quota', 'QuotaExceededError');
                },
                close: async () => {
                  if (mode === 'close-fail')
                    throw new DOMException('Injected close failure', 'NotAllowedError');
                  await writable.close();
                },
                abort: (reason?: unknown) => writable.abort(reason)
              };
            };
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
      });
    }
  };
}
export async function downloadSandboxArtifact() {
  if (!lastDestination) throw new Error('No native sandbox export');
  const file = await lastDestination.getFile();
  collectionUrl = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = collectionUrl;
  link.download = 'native-sandbox-export.bin';
  document.body.append(link);
  link.click();
  link.remove();
}
export function releaseSandboxArtifact() {
  if (collectionUrl) {
    URL.revokeObjectURL(collectionUrl);
    collectionUrl = undefined;
  }
}
export async function sandboxWritableSupported() {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle('export-capability-probe', { create: true });
  try {
    return typeof handle.createWritable === 'function';
  } finally {
    await root.removeEntry('export-capability-probe');
  }
}
