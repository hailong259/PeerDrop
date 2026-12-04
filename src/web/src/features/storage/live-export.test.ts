import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { FileManifest } from '../transfer/protocol-types';
import type { StoragePort } from './storage-types';
import { openLiveDirectoryExport } from './live-export';

function makeDirectoryFixture() {
  const files = new Map<string, Uint8Array>();
  const swapWrites = new Map<string, Uint8Array[]>();
  let writeMock: ((chunk: Uint8Array) => Promise<void>) | undefined;
  let closeMock: (() => Promise<void>) | undefined;
  let queryPermissionMock: ((opts: { mode: 'readwrite' }) => Promise<PermissionState>) | undefined;
  const abortSpy = vi.fn(async () => {});
  const closeSpy = vi.fn(async () => {
    if (closeMock) await closeMock();
  });
  const writeSpy = vi.fn(async (chunk: Uint8Array) => {
    if (writeMock) await writeMock(chunk);
  });

  const directory = {
    kind: 'directory',
    name: 'Downloads',
    async queryPermission(opts: { mode: 'readwrite' }) {
      return queryPermissionMock ? queryPermissionMock(opts) : 'granted';
    },
    async getFileHandle(name: string, options?: { create?: boolean }) {
      const existing = files.get(name);
      if (!existing && !options?.create) {
        throw new DOMException('Not found', 'NotFoundError');
      }
      if (!existing && options?.create) {
        files.set(name, new Uint8Array(0));
      }
      return {
        name,
        async createWritable() {
          const chunks: Uint8Array[] = [];
          swapWrites.set(name, chunks);
          return {
            async write(data: Uint8Array) {
              await writeSpy(data);
              chunks.push(new Uint8Array(data));
            },
            async close() {
              await closeSpy();
              const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
              const out = new Uint8Array(total);
              let offset = 0;
              for (const c of chunks) {
                out.set(c, offset);
                offset += c.byteLength;
              }
              files.set(name, out);
            },
            async abort() {
              await abortSpy();
              swapWrites.delete(name);
            }
          };
        }
      };
    },
    async removeEntry(name: string) {
      files.delete(name);
    }
  } as unknown as FileSystemDirectoryHandle;

  const removeSpy = vi.spyOn(directory, 'removeEntry');

  return {
    directory,
    files,
    writeSpy,
    closeSpy,
    abortSpy,
    removeSpy,
    setWriteImpl(fn: (chunk: Uint8Array) => Promise<void>) {
      writeMock = fn;
    },
    setCloseImpl(fn: () => Promise<void>) {
      closeMock = fn;
    },
    setQueryPermissionImpl(fn: (opts: { mode: 'readwrite' }) => Promise<PermissionState>) {
      queryPermissionMock = fn;
    }
  };
}

function makeManifest(size: number, name = 'video.bin'): FileManifest {
  return {
    protocolVersion: 2,
    transferId: randomUUID(),
    size,
    fastFingerprint: 'a'.repeat(64),
    integrityBlockSize: 1048576,
    name,
    mimeType: 'application/octet-stream',
    lastModified: 1
  };
}

describe('live-export', () => {
  it('streams_blocks_incrementally_and_commits_atomically_on_finalize', async () => {
    const f = makeDirectoryFixture();
    const block0 = new Uint8Array(1048576).fill(11);
    const block1 = new Uint8Array(17).fill(29);
    const manifest = makeManifest(block0.length + block1.length);

    const live = await openLiveDirectoryExport(f.directory, manifest, 0);
    expect(live).not.toBeNull();
    expect(live!.savedFileName).toBe('video.bin');

    const settled: number[] = [];
    expect(live!.enqueueBlock(block0, () => settled.push(block0.length))).toBe(true);
    expect(live!.enqueueBlock(block1, () => settled.push(block1.length))).toBe(true);

    const savedName = await live!.finalize();
    expect(savedName).toBe('video.bin');
    expect(f.closeSpy).toHaveBeenCalledOnce();
    expect(f.removeSpy).not.toHaveBeenCalled();
    expect(settled).toEqual([block0.length, block1.length]);

    const written = f.files.get('video.bin')!;
    expect(written.byteLength).toBe(manifest.size);
    expect(createHash('sha256').update(written).digest('hex')).toBe(
      createHash('sha256').update(block0).update(block1).digest('hex')
    );
  });

  it('abort_cleans_writable_and_removes_zero_byte_placeholder_file', async () => {
    const f = makeDirectoryFixture();
    const manifest = makeManifest(1048576);

    const live = await openLiveDirectoryExport(f.directory, manifest, 0);
    expect(f.files.has('video.bin')).toBe(true);

    live!.enqueueBlock(new Uint8Array(1048576).fill(7));
    await live!.abort();

    expect(f.abortSpy).toHaveBeenCalledOnce();
    expect(f.removeSpy).toHaveBeenCalledWith('video.bin');
    expect(f.files.has('video.bin')).toBe(false);
  });

  it('mid_transfer_write_failure_cleans_placeholder_and_reports_fallback_on_finalize', async () => {
    const f = makeDirectoryFixture();
    const manifest = makeManifest(1048576 + 17);
    let writes = 0;
    f.setWriteImpl(async () => {
      if (++writes === 2) throw new DOMException('full', 'QuotaExceededError');
    });

    const live = await openLiveDirectoryExport(f.directory, manifest, 0);
    const settled: number[] = [];
    expect(live!.enqueueBlock(new Uint8Array(1048576).fill(3), () => settled.push(1048576))).toBe(
      true
    );
    expect(live!.enqueueBlock(new Uint8Array(17).fill(4), () => settled.push(17))).toBe(true);

    await expect(live!.finalize()).rejects.toThrow('LIVE_EXPORT_FALLBACK');
    expect(settled).toEqual([1048576, 17]);
    expect(live!.enqueueBlock(new Uint8Array(4))).toBe(false);
    expect(f.closeSpy).not.toHaveBeenCalled();
    expect(f.abortSpy).toHaveBeenCalled();
    expect(f.removeSpy).toHaveBeenCalledWith('video.bin');
  });

  it('close_failure_propagates_canonical_error_and_cleans_placeholder', async () => {
    const f = makeDirectoryFixture();
    const manifest = makeManifest(10);
    f.setCloseImpl(async () => {
      throw new DOMException('Permission revoked', 'NotAllowedError');
    });

    const live = await openLiveDirectoryExport(f.directory, manifest, 0);
    live!.enqueueBlock(new Uint8Array(10).fill(5));

    await expect(live!.finalize()).rejects.toThrow('DIRECTORY_PERMISSION_DENIED');
    expect(f.abortSpy).toHaveBeenCalledOnce();
    expect(f.removeSpy).toHaveBeenCalledWith('video.bin');
    expect(f.files.has('video.bin')).toBe(false);
  });

  it('resume_prefills_verified_prefix_from_storage_before_streaming_remaining_blocks', async () => {
    const f = makeDirectoryFixture();
    const prefix = new Uint8Array(1048576).fill(19);
    const tail = new Uint8Array(17).fill(23);
    const manifest = makeManifest(prefix.length + tail.length, 'resumed.bin');
    const storage = {
      getFile: vi.fn(async () => new File([prefix], `${manifest.transferId}.partial`))
    } as unknown as StoragePort;

    const live = await openLiveDirectoryExport(f.directory, manifest, prefix.length, storage);
    expect(live).not.toBeNull();
    expect(storage.getFile).toHaveBeenCalledWith(manifest.transferId);

    live!.enqueueBlock(tail);
    const savedName = await live!.finalize();
    expect(savedName).toBe('resumed.bin');

    const written = f.files.get('resumed.bin')!;
    expect(createHash('sha256').update(written).digest('hex')).toBe(
      createHash('sha256').update(prefix).update(tail).digest('hex')
    );
  });

  it('concurrent_finalize_and_abort_preserves_committed_file_when_close_succeeds', async () => {
    const f = makeDirectoryFixture();
    const data = new Uint8Array(64).fill(9);
    const manifest = makeManifest(data.length, 'committed.bin');
    let releaseClose!: () => void;
    f.setCloseImpl(
      () =>
        new Promise<void>(resolve => {
          releaseClose = resolve;
        })
    );

    const live = await openLiveDirectoryExport(f.directory, manifest, 0);
    expect(live).not.toBeNull();
    live!.enqueueBlock(data);

    const finalizePromise = live!.finalize();
    await vi.waitFor(() => expect(releaseClose).toBeTypeOf('function'));

    const abortPromise = live!.abort();
    releaseClose();

    await expect(finalizePromise).resolves.toBe('committed.bin');
    await abortPromise;
    expect(f.removeSpy).not.toHaveBeenCalled();
    expect(f.files.get('committed.bin')).toEqual(data);
  });

  it('abort_during_finalize_permission_check_rejects_with_EXPORT_CANCELLED', async () => {
    const f = makeDirectoryFixture();
    const data = new Uint8Array(32).fill(4);
    const manifest = makeManifest(data.length, 'cancelled-perm.bin');
    const live = await openLiveDirectoryExport(f.directory, manifest, 0);
    live!.enqueueBlock(data);

    let releasePerm!: (state: PermissionState) => void;
    f.setQueryPermissionImpl(
      () =>
        new Promise<PermissionState>(resolve => {
          releasePerm = resolve;
        })
    );

    const finalizePromise = live!.finalize();
    await vi.waitFor(() => expect(releasePerm).toBeTypeOf('function'));

    const abortPromise = live!.abort();
    releasePerm('granted');

    await expect(finalizePromise).rejects.toThrow('EXPORT_CANCELLED');
    await abortPromise;
    expect(f.files.has('cancelled-perm.bin')).toBe(false);
  });

  it('resume_prefill_aborts_early_when_signal_aborts_mid_loop', async () => {
    const f = makeDirectoryFixture();
    const total = 3 * 1048576;
    const prefix = new Uint8Array(total).fill(13);
    const manifest = makeManifest(total, 'prefill-abort.bin');
    const ac = new AbortController();
    let writes = 0;
    f.setWriteImpl(async () => {
      if (++writes === 1) ac.abort();
    });
    const storage = {
      getFile: vi.fn(async () => new File([prefix], `${manifest.transferId}.partial`))
    } as unknown as StoragePort;

    const live = await openLiveDirectoryExport(f.directory, manifest, total, storage, ac.signal);

    expect(live).toBeNull();
    expect(writes).toBe(1);
    expect(f.removeSpy).toHaveBeenCalledWith('prefill-abort.bin');
    expect(f.files.has('prefill-abort.bin')).toBe(false);
  });
});
