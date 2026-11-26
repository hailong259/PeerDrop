import type { TransferRecord } from '../storage/storage-types';
import type { FileManifest } from './protocol-types';
import { validateManifest } from './manifest';
import { BLOCK_BYTES, isUint } from './protocol-validation';
import { hashSource } from './hashing';
import { computeFastFingerprint } from './fingerprint';
export type ResumeHash = (
  file: Blob,
  signal: AbortSignal,
  onProgress: (bytes: number) => void
) => Promise<string>;
export type ControlEvent = {
  type: 'unavailable' | 'session-expired' | 'credential-invalidated' | 'user-closed';
  sessionId: string;
};
export class ResumeError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ResumeError';
  }
}
export async function validateResumeSource(
  file: File,
  record: TransferRecord,
  signal: AbortSignal,
  onProgress: (bytes: number) => void,
  hash: ResumeHash = hashSource
): Promise<void> {
  validateResumeCheckpoint(record);
  signal.throwIfAborted();
  if (file.size !== record.manifest.size) throw new ResumeError('SOURCE_MISMATCH');
  if (record.manifest.fastFingerprint) {
    const fp = await computeFastFingerprint(file, file.name, file.size, file.lastModified);
    if (fp !== record.manifest.fastFingerprint) throw new ResumeError('SOURCE_MISMATCH');
  } else if (record.manifest.fullFileSha256) {
    if ((await hash(file, signal, onProgress)) !== record.manifest.fullFileSha256)
      throw new ResumeError('SOURCE_MISMATCH');
  } else {
    throw new ResumeError('SOURCE_MISMATCH');
  }
  signal.throwIfAborted();
}
export function validateResumeCheckpoint(record: TransferRecord): void {
  validateManifest(record.manifest);
  const { durableOffset, nextBlockIndex } = record.checkpoint;
  if (
    !isUint(durableOffset) ||
    !isUint(nextBlockIndex) ||
    durableOffset > record.manifest.size ||
    (durableOffset !== record.manifest.size && durableOffset % BLOCK_BYTES !== 0) ||
    nextBlockIndex !== Math.ceil(durableOffset / BLOCK_BYTES)
  )
    throw new ResumeError('CHECKPOINT_INVALID');
}
export function sameManifest(a: FileManifest, b: FileManifest) {
  return (
    a.protocolVersion === b.protocolVersion &&
    a.transferId === b.transferId &&
    a.size === b.size &&
    (a.fastFingerprint
      ? a.fastFingerprint === b.fastFingerprint
      : a.fullFileSha256 === b.fullFileSha256) &&
    a.integrityBlockSize === b.integrityBlockSize &&
    a.name === b.name &&
    a.mimeType === b.mimeType &&
    a.lastModified === b.lastModified
  );
}
export function resumeRecord(manifest: FileManifest, durableOffset: number): TransferRecord {
  const record: TransferRecord = {
    schemaVersion: 1,
    manifest,
    checkpoint: { durableOffset, nextBlockIndex: Math.ceil(durableOffset / BLOCK_BYTES) },
    stage: 'paused',
    updatedAt: Date.now(),
    locator: `${manifest.transferId}.partial`
  };
  validateResumeCheckpoint(record);
  return record;
}
