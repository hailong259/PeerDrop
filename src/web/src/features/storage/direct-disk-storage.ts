import {safeExportName} from './export';

export const FLUSH_SIZE = 8_388_608; // 8 MiB buffer for NVMe/SSD streaming efficiency

export interface DirectFileStream {
  readonly fileName: string;
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<string>;
  abort(reason?: unknown): Promise<void>;
}

export class DirectDiskStorage {
  constructor(private readonly directory: FileSystemDirectoryHandle) {}

  async openFile(name: string, _size?: number): Promise<DirectFileStream> {
    const safeName = safeExportName(name);
    const fileHandle = await this.directory.getFileHandle(safeName, {create: true});
    const writable = await fileHandle.createWritable({keepExistingData: false});

    let buffer: Uint8Array[] = [];
    let bufferedBytes = 0;

    const flush = async () => {
      if (bufferedBytes === 0) return;
      if (buffer.length === 1) {
        await writable.write(buffer[0] as unknown as BufferSource);
      } else {
        const combined = new Uint8Array(bufferedBytes);
        let offset = 0;
        for (const chunk of buffer) {
          combined.set(chunk, offset);
          offset += chunk.length;
        }
        await writable.write(combined as unknown as BufferSource);
      }
      buffer = [];
      bufferedBytes = 0;
    };

    return {
      fileName: safeName,
      async write(chunk: Uint8Array) {
        buffer.push(chunk);
        bufferedBytes += chunk.length;
        if (bufferedBytes >= FLUSH_SIZE) {
          await flush();
        }
      },
      async close(): Promise<string> {
        await flush();
        await writable.close();
        return safeName;
      },
      async abort(reason?: unknown) {
        buffer = [];
        bufferedBytes = 0;
        await writable.abort(reason).catch(() => {});
      },
    };
  }
}
