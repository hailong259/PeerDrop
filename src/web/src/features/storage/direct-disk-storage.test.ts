import {describe,it,expect,vi} from 'vitest';
import {DirectDiskStorage,FLUSH_SIZE} from './direct-disk-storage';

function createMockDirectory() {
  const writtenChunks: Uint8Array[] = [];
  let closed = false;
  let aborted = false;
  const mockWritable = {
    write: vi.fn(async (data: Uint8Array) => {
      writtenChunks.push(new Uint8Array(data));
    }),
    close: vi.fn(async () => {
      closed = true;
    }),
    abort: vi.fn(async () => {
      aborted = true;
    }),
  } as unknown as FileSystemWritableFileStream;

  const mockFileHandle = {
    name: 'test.bin',
    createWritable: vi.fn(async () => mockWritable),
  } as unknown as FileSystemFileHandle;

  const mockDir = {
    getFileHandle: vi.fn(async (name: string, opts?: {create?: boolean}) => ({
      ...mockFileHandle,
      name,
    })),
  } as unknown as FileSystemDirectoryHandle;

  return {mockDir,mockWritable,writtenChunks,getClosed: () => closed,getAborted: () => aborted};
}

describe('DirectDiskStorage', () => {
  it('writes chunks sequentially and flushes remaining on close', async () => {
    const {mockDir,mockWritable,writtenChunks,getClosed} = createMockDirectory();
    const storage = new DirectDiskStorage(mockDir);

    const stream = await storage.openFile('my-photo.jpg', 1000);
    const chunk1 = new Uint8Array([1, 2, 3, 4]);
    const chunk2 = new Uint8Array([5, 6, 7, 8]);

    await stream.write(chunk1);
    await stream.write(chunk2);

    const savedName = await stream.close();
    expect(savedName).toBe('my-photo.jpg');
    expect(getClosed()).toBe(true);
    expect(mockWritable.write).toHaveBeenCalled();

    // Verify all bytes were written
    const totalBytes = writtenChunks.reduce((sum, c) => sum + c.length, 0);
    expect(totalBytes).toBe(8);
  });

  it('automatically flushes when buffer reaches FLUSH_SIZE (8 MiB)', async () => {
    const {mockDir,mockWritable} = createMockDirectory();
    const storage = new DirectDiskStorage(mockDir);

    const stream = await storage.openFile('large-file.dat', 10 * 1024 * 1024);
    const bigChunk = new Uint8Array(FLUSH_SIZE);
    bigChunk.fill(42);

    await stream.write(bigChunk);
    // Should have flushed immediately upon reaching FLUSH_SIZE
    expect(mockWritable.write).toHaveBeenCalledTimes(1);

    await stream.close();
    expect(mockWritable.close).toHaveBeenCalledTimes(1);
  });

  it('aborts writable stream on abort', async () => {
    const {mockDir,mockWritable,getAborted} = createMockDirectory();
    const storage = new DirectDiskStorage(mockDir);

    const stream = await storage.openFile('cancelled.bin', 5000);
    await stream.write(new Uint8Array([1, 2, 3]));
    await stream.abort(new Error('USER_CANCELLED'));

    expect(getAborted()).toBe(true);
  });

  it('sanitizes unsafe file names', async () => {
    const {mockDir} = createMockDirectory();
    const storage = new DirectDiskStorage(mockDir);

    const stream = await storage.openFile('../../../dangerous:name?.txt', 100);
    const name = await stream.close();
    expect(name).not.toContain('..');
    expect(name).not.toContain(':');
    expect(name).not.toContain('?');
  });
});
