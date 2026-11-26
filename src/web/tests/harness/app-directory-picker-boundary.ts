export const directorySandbox = 'peerdrop-receive-sandbox';

export async function testReceiveDirectory(
  mode: string
): Promise<FileSystemDirectoryHandle | null> {
  if (mode === 'cancel') return null;
  if (mode === 'denied')
    throw new DOMException('Injected directory permission denial', 'NotAllowedError');
  const root = await navigator.storage.getDirectory();
  const directory = await root.getDirectoryHandle(directorySandbox, { create: true });
  if (mode !== 'close-fail') return directory;
  return new Proxy(directory, {
    get(target, key) {
      if (key === 'getFileHandle')
        return async (name: string, options?: FileSystemGetFileOptions) => {
          const handle = await target.getFileHandle(name, options);
          return new Proxy(handle, {
            get(target, key) {
              if (key === 'createWritable')
                return async () => {
                  const writable = await target.createWritable();
                  return {
                    write: (data: FileSystemWriteChunkType) => writable.write(data),
                    close: async () => {
                      throw new DOMException(
                        'Injected destination close failure',
                        'NotAllowedError'
                      );
                    },
                    abort: (reason?: unknown) => writable.abort(reason)
                  };
                };
              const value = Reflect.get(target, key, target);
              return typeof value === 'function' ? value.bind(target) : value;
            }
          });
        };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}
