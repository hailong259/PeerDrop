import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest';
import {MemoryBlobStorage,RAM_WARN_THRESHOLD,shouldWarnRam} from './memory-blob-storage';

describe('MemoryBlobStorage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('correctly flags total size exceeding 500 MB', () => {
    expect(shouldWarnRam(RAM_WARN_THRESHOLD)).toBe(false);
    expect(shouldWarnRam(RAM_WARN_THRESHOLD + 1)).toBe(true);
    expect(shouldWarnRam(100 * 1024 * 1024)).toBe(false);
  });

  it('buffers chunks in RAM and generates a valid Blob', async () => {
    const storage = new MemoryBlobStorage();
    const stream = storage.openFile('test.txt', 'text/plain');

    const chunk1 = new TextEncoder().encode('Hello, ');
    const chunk2 = new TextEncoder().encode('PeerDrop!');

    stream.write(chunk1);
    stream.write(chunk2);

    const blob = stream.getBlob();
    expect(blob.size).toBe(chunk1.length + chunk2.length);
    expect(blob.type).toBe('text/plain');

    const text = await blob.text();
    expect(text).toBe('Hello, PeerDrop!');
  });

  it('triggers synthetic download and frees internal RAM chunks', async () => {
    const storage = new MemoryBlobStorage();
    const stream = storage.openFile('data.bin');

    stream.write(new Uint8Array([1, 2, 3]));

    const click = vi.fn();
    const anchor = {href: '', download: '', click, remove: vi.fn()};
    vi.stubGlobal('document', {
      body: {appendChild: vi.fn(), removeChild: vi.fn(), append: vi.fn()},
      createElement: () => anchor,
    });

    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const fileName = await stream.saveAndDownload();
    expect(fileName).toBe('data.bin');
    expect(click).toHaveBeenCalled();

    // After saveAndDownload, internal chunks should be emptied
    expect(stream.bufferedBytes).toBe(0);

    // Fast forward timer to check revoke
    vi.advanceTimersByTime(15000);
    expect(revoke).toHaveBeenCalledWith('blob:mock-url');
  });

  it('aborts and clears memory without downloading', () => {
    const storage = new MemoryBlobStorage();
    const stream = storage.openFile('cancel.bin');

    stream.write(new Uint8Array([1, 2, 3, 4, 5]));
    expect(stream.bufferedBytes).toBe(5);

    stream.abort();
    expect(stream.bufferedBytes).toBe(0);
  });
});
