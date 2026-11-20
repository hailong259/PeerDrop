import {safeExportName} from './export';

export const RAM_WARN_THRESHOLD = 524_288_000; // 500 MB RAM Exhaustion Guard (matching VGO RAM_WARN)

export function shouldWarnRam(totalBytes: number): boolean {
  return totalBytes > RAM_WARN_THRESHOLD;
}

export interface MemoryFileStream {
  readonly fileName: string;
  readonly mimeType: string;
  readonly bufferedBytes: number;
  write(chunk: Uint8Array): void;
  getBlob(): Blob;
  saveAndDownload(): Promise<string>;
  abort(): void;
}

export class MemoryBlobStorage {
  openFile(name: string, mimeType = 'application/octet-stream'): MemoryFileStream {
    const safeName = safeExportName(name);
    let chunks: Uint8Array[] = [];
    let bufferedBytes = 0;

    return {
      get fileName() {
        return safeName;
      },
      get mimeType() {
        return mimeType;
      },
      get bufferedBytes() {
        return bufferedBytes;
      },
      write(chunk: Uint8Array) {
        chunks.push(chunk);
        bufferedBytes += chunk.length;
      },
      getBlob() {
        return new Blob(chunks as unknown as BlobPart[], {type: mimeType});
      },
      async saveAndDownload(): Promise<string> {
        if (typeof document === 'undefined') return safeName;
        const blob = new Blob(chunks as unknown as BlobPart[], {type: mimeType});
        chunks = [];
        bufferedBytes = 0;

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = safeName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);

        setTimeout(() => URL.revokeObjectURL(url), 15000);
        return safeName;
      },
      abort() {
        chunks = [];
        bufferedBytes = 0;
      },
    };
  }
}
