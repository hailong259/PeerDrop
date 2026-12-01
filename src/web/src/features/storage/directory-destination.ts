import { safeExportName, type NativeExportPort } from './export';

type DirectoryPermission = FileSystemDirectoryHandle & {
  queryPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
};
type DirectoryPicker = (options: { mode: 'readwrite' }) => Promise<DirectoryPermission>;

function picker(): DirectoryPicker | undefined {
  const value = Reflect.get(globalThis, 'showDirectoryPicker');
  return globalThis.isSecureContext !== false && typeof value === 'function' ? value : undefined;
}

export function canChooseReceiveDirectory(): boolean {
  if (import.meta.env.MODE === 'test') {
    const override = Reflect.get(globalThis, '__PEERDROP_TEST_DIRECTORY_MODE__');
    if (typeof override === 'string') return override !== 'unsupported';
  }
  return !!picker();
}

export async function chooseReceiveDirectory(): Promise<FileSystemDirectoryHandle | null> {
  if (import.meta.env.MODE === 'test') {
    const override = Reflect.get(globalThis, '__PEERDROP_TEST_DIRECTORY_MODE__');
    if (typeof override === 'string' && override !== 'unsupported') {
      const { testReceiveDirectory } =
        await import('../../../tests/harness/app-directory-picker-boundary');
      return testReceiveDirectory(override);
    }
  }
  const choose = picker();
  if (!choose) throw new Error('DIRECTORY_PICKER_UNSUPPORTED');
  try {
    const directory = await choose.call(globalThis, { mode: 'readwrite' });
    if (
      directory.kind !== 'directory' ||
      (await directory.queryPermission?.({ mode: 'readwrite' })) !== 'granted'
    )
      throw new DOMException('Directory is not writable', 'NotAllowedError');
    return directory;
  } catch (error) {
    if ((error as DOMException)?.name === 'AbortError') return null;
    throw error;
  }
}

function candidate(original: string, collision: number): string {
  if (!collision) return original;
  const lastDot = original.lastIndexOf('.');
  const extension = lastDot > 0 ? original.slice(lastDot) : '';
  const suffix = ` (${collision})`;
  const stem = lastDot > 0 ? original.slice(0, lastDot) : original;
  return (
    Array.from(stem)
      .slice(0, Math.max(1, 200 - extension.length - suffix.length))
      .join('') +
    suffix +
    extension
  );
}

export function directoryDestination(directory: FileSystemDirectoryHandle): NativeExportPort {
  return {
    authorizedDirectory: true,
    async chooseDestination(original) {
      const dirWithPermission = directory as DirectoryPermission;
      if (
        dirWithPermission.queryPermission &&
        (await dirWithPermission.queryPermission({ mode: 'readwrite' })) !== 'granted'
      )
        throw new DOMException('Directory permission revoked', 'NotAllowedError');
      const name = safeExportName(original);
      for (let index = 0; index < 1000; index++) {
        const next = candidate(name, index);
        try {
          await directory.getFileHandle(next);
        } catch (error) {
          const code = (error as DOMException)?.name;
          if (code === 'NotFoundError') {
            return await directory.getFileHandle(next, { create: true });
          }
          if (code !== 'TypeMismatchError') throw error;
        }
      }
      throw new Error('EXPORT_NAME_EXHAUSTED');
    }
  };
}
