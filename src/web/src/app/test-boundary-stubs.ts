import { OpfsClient } from '../features/storage/opfs-client';

export function createApplicationStorage(): OpfsClient {
  return new OpfsClient();
}

export function testQrFrame(): Promise<ImageData | null> {
  return Promise.resolve(null);
}

export function testReceiveDirectory(_mode: string): Promise<FileSystemDirectoryHandle | null> {
  return Promise.resolve(null);
}
