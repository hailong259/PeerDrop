self.onmessage = async event => {
  try {
    const root = await navigator.storage.getDirectory(),
      dir = await root.getDirectoryHandle('peerdrop-v1');
    const file = await dir.getFileHandle(`${event.data.id}.partial`);
    const handle = await Reflect.get(file, 'createSyncAccessHandle').call(file);
    try {
      if (event.data.mode === 'short') handle.truncate(1048576 + 17);
      else {
        const byte = new Uint8Array(1);
        handle.read(byte, { at: 1048576 + 3 });
        byte[0] = (byte[0] ?? 0) ^ 1;
        handle.write(byte, { at: 1048576 + 3 });
      }
      handle.flush();
    } finally {
      handle.close();
    }
    self.postMessage({ ok: true });
  } catch (error) {
    self.postMessage({ error: (error as Error).name });
  }
};
