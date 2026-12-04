import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { BLOCK_BYTES, isUint } from '../transfer/protocol-validation';
import type { JournalPort, LockedFile, TransferRecord } from './storage-types';
import { StorageError } from './storage-types';

export async function readExactly(
  file: LockedFile,
  offset: number,
  length: number,
  onBuffer: (bytes: number) => void = () => {}
): Promise<Uint8Array> {
  if (
    !isUint(offset) ||
    !isUint(length) ||
    length > BLOCK_BYTES ||
    !Number.isSafeInteger(offset + length)
  )
    throw new StorageError('STORAGE_INVALID_OFFSET');
  const bytes = new Uint8Array(length);
  onBuffer(length);
  let read = 0;
  while (read < length) {
    const n = await file.read(bytes.subarray(read), offset + read);
    if (!isUint(n) || n === 0 || n > length - read) throw new StorageError('STORAGE_TRUNCATED');
    read += n;
  }
  return bytes;
}
export function blockSha256(bytes: Uint8Array) {
  return bytesToHex(sha256(bytes));
}
export async function hashBlock(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const view =
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength &&
      bytes.buffer instanceof ArrayBuffer
        ? bytes
        : new Uint8Array(bytes);
    return bytesToHex(
      new Uint8Array(await crypto.subtle.digest('SHA-256', view as Uint8Array<ArrayBuffer>))
    );
  }
  return blockSha256(bytes);
}
export async function recoverPrefix(
  record: TransferRecord,
  file: LockedFile,
  journal: JournalPort,
  onBuffer: (bytes: number) => void = () => {}
): Promise<TransferRecord> {
  const actualSize = await file.size();
  let offset = 0,
    index = 0;
  const claimed = record.checkpoint;
  if (
    !isUint(claimed.durableOffset) ||
    !isUint(claimed.nextBlockIndex) ||
    claimed.durableOffset > record.manifest.size ||
    claimed.nextBlockIndex > Math.ceil(record.manifest.size / BLOCK_BYTES)
  )
    throw new StorageError('JOURNAL_INVALID');
  // Read exactly one block record and bounded buffer at a time. Never trust a
  // later record after the first missing, truncated or conflicting block.
  while (index < claimed.nextBlockIndex) {
    const length = Math.min(BLOCK_BYTES, record.manifest.size - offset);
    if (length <= 0 || offset + length > claimed.durableOffset || offset + length > actualSize)
      break;
    const block = await journal.block(record.manifest.transferId, index);
    if (
      !block ||
      block.index !== index ||
      block.transferId !== record.manifest.transferId ||
      block.length !== length
    )
      break;
    let matches = false;
    try {
      const bytes = await readExactly(file, offset, length, onBuffer);
      matches = (await hashBlock(bytes)) === block.sha256;
    } finally {
      onBuffer(0);
    }
    if (!matches) break;
    offset += length;
    index++;
  }
  await file.truncate(offset);
  await file.flush();
  const intact = offset === claimed.durableOffset && offset === record.manifest.size;
  const stage =
    intact && ['verified', 'saved', 'export-pending'].includes(record.stage)
      ? record.stage
      : 'paused';
  const recovered: TransferRecord = {
    ...record,
    checkpoint: { durableOffset: offset, nextBlockIndex: index },
    stage,
    updatedAt: Date.now()
  };
  await journal.rollback(recovered);
  return recovered;
}
