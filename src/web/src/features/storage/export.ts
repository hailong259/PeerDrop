import type { StoragePort, TransferRecord } from './storage-types';
import { validateResumeCheckpoint, sameManifest } from '../transfer/resume';
export type ExportOutcome =
  | { kind: 'saved' }
  | { kind: 'download-started' }
  | { kind: 'cancelled' }
  | { kind: 'failed'; code: string };
export interface NativeExportPort {
  chooseDestination(name: string): Promise<FileSystemFileHandle>;
  authorizedDirectory?: true;
}
const downloads = new Map<string, string>(),
  activeExports = new Set<string>();
const closedDestinations = new WeakMap<StoragePort, Map<string, string>>();
function receipts(storage: StoragePort) {
  let current = closedDestinations.get(storage);
  if (!current) {
    current = new Map();
    closedDestinations.set(storage, current);
  }
  return current;
}
const eligible = (record: TransferRecord) =>
  ['verified', 'export-pending', 'saved'].includes(record.stage) &&
  record.checkpoint.durableOffset === record.manifest.size;
export function safeExportName(name: string) {
  const baseName = (name.split(/[\\/]/).at(-1) ?? 'file').normalize('NFC');
  const cleaned = Array.from(baseName, ch => {
    const code = ch.charCodeAt(0);
    return code <= 0x1f || code === 0x7f || '<>:"|?*'.includes(ch) ? '_' : ch;
  })
    .join('')
    .replace(/^[. ]+|[. ]+$/g, '');
  const points = Array.from(cleaned);
  let bytes = 0;
  const encoder = new TextEncoder();
  const bounded =
    points
      .filter(point => (bytes += encoder.encode(point).length) <= 190)
      .join('')
      .replace(/[. ]+$/g, '') || 'file';
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(bounded)
    ? '_' + bounded
    : bounded;
}
function defaultPicker(): NativeExportPort | null {
  if (
    typeof window === 'undefined' ||
    typeof Reflect.get(window, 'showSaveFilePicker') !== 'function'
  )
    return null;
  return {
    chooseDestination: name =>
      Reflect.get(window, 'showSaveFilePicker').call(window, { suggestedName: name })
  };
}
function errorCode(error: unknown) {
  if ((error as Error)?.name === 'QuotaExceededError') return 'EXPORT_QUOTA_EXCEEDED';
  if ((error as Error)?.name === 'NotAllowedError') return 'EXPORT_PERMISSION_DENIED';
  const message = (error as Error)?.message;
  return typeof message === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(message)
    ? message
    : 'EXPORT_FAILED';
}
function revoke(id: string) {
  const url = downloads.get(id);
  if (url) {
    URL.revokeObjectURL(url);
    downloads.delete(id);
  }
}
export async function exportVerifiedFile(
  record: TransferRecord,
  storage: StoragePort,
  signal: AbortSignal,
  native?: NativeExportPort | null,
  onBuffer: (bytes: number) => void = () => {},
  options?: { skipReverify?: boolean }
): Promise<ExportOutcome> {
  const id = record.manifest.transferId;
  if (activeExports.has(id)) return { kind: 'failed', code: 'EXPORT_BUSY' };
  activeExports.add(id);
  let writable: FileSystemWritableFileStream | undefined,
    operation = false,
    interrupted: Promise<void> | undefined;
  let readBuffer = 0,
    storageBuffer = 0;
  const report = () => onBuffer(readBuffer + storageBuffer);
  const unsubscribe = storage.onBuffer?.(bytes => {
    storageBuffer = bytes;
    report();
  });
  const abort = () => {
    if (operation && storage.interrupt) {
      interrupted = storage.interrupt(id);
      void interrupted.catch(() => {});
    }
    if (writable) void writable.abort(signal.reason).catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    validateResumeCheckpoint(record);
    const pending = receipts(storage),
      closedName = pending.get(id);
    if (closedName) {
      await storage.markSaved(id, closedName);
      pending.delete(id);
      setTimeout(() => {
        void storage.discard(id).catch(() => {});
        receipts(storage).delete(id);
        revoke(id);
      }, 60000);
      return { kind: 'saved' };
    }
    if (!eligible(record)) throw new Error('EXPORT_UNVERIFIED');
    const picker = native === undefined ? defaultPicker() : native;
    // Invoke the native boundary while the user's activation is still live.
    // No destination bytes are written until the fresh record/hash is checked.
    let destination =
      picker && !picker.authorizedDirectory
        ? await picker.chooseDestination(safeExportName(record.manifest.name))
        : null;
    signal.throwIfAborted();
    const current = await storage.get(id);
    if (!current || !eligible(current) || !sameManifest(record.manifest, current.manifest))
      throw new Error('EXPORT_UNVERIFIED');
    operation = true;
    const alreadyVerified =
      options?.skipReverify === true &&
      current.stage === 'verified' &&
      typeof current.manifest.fullFileSha256 === 'string';
    if (!alreadyVerified && !(await storage.verify(id))) {
      await storage.setStage(id, 'failed');
      throw new Error('FILE_HASH_MISMATCH');
    }
    signal.throwIfAborted();
    await storage.setStage(id, 'exporting');
    const file = await storage.getFile(id);
    signal.throwIfAborted();
    if (file.size !== record.manifest.size) throw new Error('FILE_SIZE_MISMATCH');
    if (picker?.authorizedDirectory) {
      if (pending.size >= 32) throw new Error('EXPORT_JOURNAL_PENDING');
      destination = await picker.chooseDestination(safeExportName(record.manifest.name));
      signal.throwIfAborted();
    }
    if (destination) {
      writable = await destination.createWritable();
      signal.throwIfAborted();
      for (let offset = 0; offset < file.size; offset += 1048576) {
        signal.throwIfAborted();
        const length = Math.min(1048576, file.size - offset),
          bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
        readBuffer = bytes.length;
        report();
        if (bytes.length !== length) throw new Error('SOURCE_TRUNCATED');
        await writable.write(bytes);
        readBuffer = 0;
        report();
        signal.throwIfAborted();
      }
      await writable.close();
      writable = undefined;
      if (picker?.authorizedDirectory) {
        pending.set(id, destination.name);
        await storage.markSaved(id, destination.name);
        pending.delete(id);
      } else await storage.setStage(id, 'saved');
      setTimeout(() => {
        void storage.discard(id).catch(() => {});
        receipts(storage).delete(id);
        revoke(id);
      }, 60000);
      return { kind: 'saved' };
    }
    if (!downloads.has(id) && downloads.size >= 4) {
      const oldest = downloads.keys().next().value;
      if (oldest) revoke(oldest);
    }
    let url = downloads.get(id);
    if (!url) {
      url = URL.createObjectURL(file);
      downloads.set(id, url);
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = safeExportName(record.manifest.name);
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
    setTimeout(() => {
      void storage.discard(id).catch(() => {});
      revoke(id);
    }, 60000);
    await storage.setStage(id, 'export-pending');
    return { kind: 'download-started' };
  } catch (error) {
    if (writable) await writable.abort().catch(() => {});
    await interrupted?.catch(() => {});
    const code = errorCode(error);
    if (operation && code !== 'STORAGE_LOCKED')
      await storage
        .setStage(
          id,
          [
            'FILE_HASH_MISMATCH',
            'FILE_SIZE_MISMATCH',
            'SOURCE_TRUNCATED',
            'PARTIAL_FILE_MISSING'
          ].includes(code)
            ? 'failed'
            : 'verified'
        )
        .catch(() => {});
    if (signal.aborted || (error as Error)?.name === 'AbortError') return { kind: 'cancelled' };
    return { kind: 'failed', code };
  } finally {
    signal.removeEventListener('abort', abort);
    if (operation) await storage.close(id).catch(() => {});
    unsubscribe?.();
    readBuffer = storageBuffer = 0;
    report();
    activeExports.delete(id);
  }
}
export async function confirmSaved(
  id: string,
  removePartial: boolean,
  storage: StoragePort
): Promise<void> {
  const record = await storage.get(id);
  if (!record || !eligible(record) || !['export-pending', 'saved'].includes(record.stage))
    throw new Error('EXPORT_NOT_CONFIRMED');
  await storage.setStage(id, 'saved');
  revoke(id);
  if (removePartial) await storage.discard(id);
  else await storage.close(id);
}
export function releaseExportLeases() {
  for (const id of Array.from(downloads.keys())) revoke(id);
}
export async function discardBrowserCopy(id: string, storage: StoragePort) {
  await storage.discard(id);
  receipts(storage).delete(id);
  revoke(id);
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', releaseExportLeases);
