import { afterEach, it, expect, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import {
  exportVerifiedFile,
  confirmSaved,
  discardBrowserCopy,
  releaseExportLeases,
  type NativeExportPort
} from './export';
import type { StoragePort, TransferRecord } from './storage-types';
afterEach(() => {
  releaseExportLeases();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function fixture() {
  const id = randomUUID(),
    bytes = new Uint8Array(1048576 + 17).fill(31),
    readSizes: number[] = [];
  const file = new File([bytes], 'uuid.partial');
  const slice = file.slice.bind(file);
  file.slice = (start = 0, end = file.size) => {
    readSizes.push(end - start);
    return slice(start, end);
  };
  const record: TransferRecord = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 1,
      transferId: id,
      size: bytes.length,
      fullFileSha256: createHash('sha256').update(bytes).digest('hex'),
      integrityBlockSize: 1048576,
      name: 'Ảnh.bin',
      mimeType: '',
      lastModified: 1
    },
    checkpoint: { durableOffset: bytes.length, nextBlockIndex: 2 },
    stage: 'verified',
    updatedAt: 0,
    locator: id + '.partial'
  };
  let saved: TransferRecord | null = record;
  const written = createHash('sha256');
  let writtenBytes = 0;
  const writable = {
    write: vi.fn(async (data: Uint8Array) => {
      written.update(data);
      writtenBytes += data.length;
    }),
    close: vi.fn(async () => {}),
    abort: vi.fn(async () => {})
  };
  const destination = {
    name: 'Ảnh (1).bin',
    createWritable: vi.fn(async () => writable)
  } as unknown as FileSystemFileHandle;
  const native: NativeExportPort = { chooseDestination: vi.fn(async () => destination) };
  const storage: StoragePort = {
    create: vi.fn(),
    commitBlock: vi.fn(),
    recover: vi.fn(),
    verify: vi.fn(async () => true),
    get: vi.fn(async () => saved),
    getFile: vi.fn(async () => file),
    setStage: vi.fn(async (_id, stage) => {
      saved = { ...saved!, stage };
      return saved;
    }),
    setRemoteActor: vi.fn(),
    markSaved: vi.fn(async (_id, savedFileName) => {
      saved = { ...saved!, stage: 'saved', savedFileName };
      return saved;
    }),
    list: vi.fn(async () => (saved ? [saved] : [])),
    close: vi.fn(async () => {}),
    discard: vi.fn(async () => {
      saved = null;
    })
  };
  return {
    record,
    storage,
    native,
    writable,
    readSizes,
    get saved() {
      return saved;
    },
    get writtenBytes() {
      return writtenBytes;
    },
    written
  };
}
function downloadDom() {
  const click = vi.fn(),
    anchor = { href: '', download: '', click, remove: vi.fn() };
  vi.stubGlobal('document', { body: { append: vi.fn() }, createElement: () => anchor });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:owned-download');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  return { click, revoke, anchor };
}
it('picker_close_success_automatically_cleans_up_storage', async () => {
  vi.useFakeTimers();
  const f = fixture(),
    buffers: number[] = [];
  expect(
    await exportVerifiedFile(f.record, f.storage, new AbortController().signal, f.native, n =>
      buffers.push(n)
    )
  ).toMatchObject({ kind: 'saved' });
  expect(f.writable.close).toHaveBeenCalledOnce();
  expect(f.writtenBytes).toBe(f.record.manifest.size);
  expect(f.written.digest('hex')).toBe(f.record.manifest.fullFileSha256);
  expect(f.readSizes).toEqual([1048576, 17]);
  expect(Math.max(...buffers)).toBe(1048576);
  expect(buffers.at(-1)).toBe(0);
  expect(f.saved!.stage).toBe('saved');
  await vi.advanceTimersByTimeAsync(60000);
  expect(f.storage.discard).toHaveBeenCalledOnce();
  expect(f.saved).toBeNull();
  vi.useRealTimers();
});
it('download_started_retains_browser_copy_until_confirmed_or_discarded', async () => {
  vi.useFakeTimers();
  const dom = downloadDom(),
    f = fixture();
  expect(await exportVerifiedFile(f.record, f.storage, new AbortController().signal, null)).toEqual(
    { kind: 'download-started' }
  );
  expect(dom.click).toHaveBeenCalledOnce();
  expect(f.saved!.stage).toBe('export-pending');
  expect(dom.revoke).not.toHaveBeenCalled();
  expect(f.storage.discard).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(120000);
  expect(f.storage.discard).not.toHaveBeenCalled();
  expect(dom.revoke).not.toHaveBeenCalled();
  vi.useRealTimers();
});
it('directory_export_retries_the_journal_without_creating_a_second_destination', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const native = { ...f.native, authorizedDirectory: true as const };
  vi.mocked(f.storage.markSaved).mockRejectedValueOnce(new Error('STORAGE_FAILED'));
  expect(
    await exportVerifiedFile(f.record, f.storage, new AbortController().signal, native)
  ).toEqual({ kind: 'failed', code: 'STORAGE_FAILED' });
  expect(f.saved?.stage).toBe('verified');
  expect(
    await exportVerifiedFile(f.record, f.storage, new AbortController().signal, native)
  ).toMatchObject({ kind: 'saved' });
  expect(native.chooseDestination).toHaveBeenCalledOnce();
  expect(f.writable.close).toHaveBeenCalledOnce();
  expect(f.storage.markSaved).toHaveBeenCalledWith(f.record.manifest.transferId, 'Ảnh (1).bin');
  await vi.advanceTimersByTimeAsync(60000);
  expect(f.storage.discard).toHaveBeenCalledOnce();
  vi.useRealTimers();
});
it('picker_cancel_keeps_verified_partial', async () => {
  const f = fixture();
  f.native.chooseDestination = async () => {
    throw new DOMException('cancel', 'AbortError');
  };
  expect(
    await exportVerifiedFile(f.record, f.storage, new AbortController().signal, f.native)
  ).toEqual({ kind: 'cancelled' });
  expect(f.saved!.stage).toBe('verified');
  expect(f.storage.discard).not.toHaveBeenCalled();
});
it('quota_or_close_failure_keeps_verified_partial', async () => {
  for (const operation of ['write', 'close'] as const) {
    const f = fixture();
    f.writable[operation].mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    expect(
      await exportVerifiedFile(f.record, f.storage, new AbortController().signal, f.native)
    ).toEqual({ kind: 'failed', code: 'EXPORT_QUOTA_EXCEEDED' });
    expect(f.saved!.stage).toBe('verified');
    expect(f.writable.abort).toHaveBeenCalled();
    expect(f.storage.discard).not.toHaveBeenCalled();
  }
});
it('confirmSaved_still_allows_explicit_cleanup_when_retained', async () => {
  const f = fixture();
  f.record.stage = 'export-pending';
  await confirmSaved(f.record.manifest.transferId, true, f.storage);
  expect(f.storage.discard).toHaveBeenCalledOnce();
  expect(f.saved).toBeNull();
});
it('active_or_unverified_file_cannot_export', async () => {
  const f = fixture();
  for (const stage of ['transferring', 'paused', 'failed'] as const)
    expect(
      await exportVerifiedFile(
        { ...f.record, stage },
        f.storage,
        new AbortController().signal,
        f.native
      )
    ).toEqual({ kind: 'failed', code: 'EXPORT_UNVERIFIED' });
  expect(f.native.chooseDestination).not.toHaveBeenCalled();
  expect(f.storage.discard).not.toHaveBeenCalled();
});
it('display_name_never_controls_opfs_path', async () => {
  const f = fixture();
  f.record.manifest.name = '../../unsafe\\name.bin';
  await exportVerifiedFile(f.record, f.storage, new AbortController().signal, f.native);
  expect(f.storage.getFile).toHaveBeenCalledWith(f.record.manifest.transferId);
  expect(f.storage.close).toHaveBeenCalledWith(f.record.manifest.transferId);
  expect(f.native.chooseDestination).toHaveBeenCalledWith('name.bin');
});
it('full_hash_failure_never_marks_saved_or_discards', async () => {
  const f = fixture();
  vi.mocked(f.storage.verify).mockResolvedValue(false);
  expect(
    await exportVerifiedFile(f.record, f.storage, new AbortController().signal, f.native)
  ).toEqual({ kind: 'failed', code: 'FILE_HASH_MISMATCH' });
  expect(f.saved!.stage).toBe('failed');
  expect(f.storage.getFile).not.toHaveBeenCalled();
  expect(f.storage.discard).not.toHaveBeenCalled();
});
it('cancel_during_native_write_aborts_destination_and_retains_verified_source', async () => {
  const f = fixture(),
    abort = new AbortController();
  f.writable.write.mockImplementation(async () => {
    abort.abort();
  });
  expect(await exportVerifiedFile(f.record, f.storage, abort.signal, f.native)).toEqual({
    kind: 'cancelled'
  });
  expect(f.writable.close).not.toHaveBeenCalled();
  expect(f.writable.abort).toHaveBeenCalled();
  expect(f.storage.close).toHaveBeenCalled();
  expect(f.saved!.stage).toBe('verified');
  expect(f.storage.discard).not.toHaveBeenCalled();
});
it('truncated_source_fails_verification_and_is_not_relabelled_verified', async () => {
  const f = fixture();
  vi.mocked(f.storage.verify).mockRejectedValue(new Error('FILE_SIZE_MISMATCH'));
  expect(
    await exportVerifiedFile(f.record, f.storage, new AbortController().signal, f.native)
  ).toEqual({ kind: 'failed', code: 'FILE_SIZE_MISMATCH' });
  expect(f.saved!.stage).toBe('failed');
  expect(f.storage.getFile).not.toHaveBeenCalled();
  expect(f.storage.discard).not.toHaveBeenCalled();
});
it('explicit_deletion_releases_pending_download_url_and_its_lease', async () => {
  const dom = downloadDom(),
    f = fixture();
  await exportVerifiedFile(f.record, f.storage, new AbortController().signal, null);
  expect(dom.revoke).not.toHaveBeenCalled();
  await discardBrowserCopy(f.record.manifest.transferId, f.storage);
  expect(f.saved).toBeNull();
  expect(dom.revoke).toHaveBeenCalledWith('blob:owned-download');
});
it('browser_download_evicts_oldest_lease_past_four_files_in_mobile_batch', async () => {
  downloadDom();
  let counter = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:lease-${++counter}`);
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  for (let i = 0; i < 5; i++) {
    const f = fixture();
    expect(
      await exportVerifiedFile(f.record, f.storage, new AbortController().signal, null)
    ).toEqual({ kind: 'download-started' });
  }
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:lease-1');
});
it('skips_redundant_reverify_when_skipReverify_is_enabled_on_verified_record_with_sha', async () => {
  const f = fixture();
  expect(
    await exportVerifiedFile(
      f.record,
      f.storage,
      new AbortController().signal,
      f.native,
      undefined,
      {
        skipReverify: true
      }
    )
  ).toEqual({ kind: 'saved' });
  expect(f.storage.verify).not.toHaveBeenCalled();
  expect(f.writable.close).toHaveBeenCalledOnce();

  // Safety net: still verifies if manifest has no fullFileSha256 or stage is not verified
  const noSha = fixture();
  noSha.record.manifest = {
    protocolVersion: 2,
    transferId: noSha.record.manifest.transferId,
    size: noSha.record.manifest.size,
    fastFingerprint: 'a'.repeat(64),
    integrityBlockSize: 1048576,
    name: noSha.record.manifest.name,
    mimeType: noSha.record.manifest.mimeType,
    lastModified: noSha.record.manifest.lastModified
  };
  expect(
    await exportVerifiedFile(
      noSha.record,
      noSha.storage,
      new AbortController().signal,
      noSha.native,
      undefined,
      {
        skipReverify: true
      }
    )
  ).toEqual({ kind: 'saved' });
  expect(noSha.storage.verify).toHaveBeenCalledOnce();
});
