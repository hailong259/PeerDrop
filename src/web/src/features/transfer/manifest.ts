import type { FileManifest } from './protocol-types';
import {
  BLOCK_BYTES,
  byteString,
  exactKeys,
  isObject,
  isSha256,
  isUint,
  isUuid,
  requireProtocol
} from './protocol-validation';
import { computeFastFingerprint } from './fingerprint';

export function validateManifest(value: unknown): FileManifest {
  requireProtocol(isObject(value));
  const keys = [
    'protocolVersion',
    'transferId',
    'size',
    'integrityBlockSize',
    'name',
    'mimeType',
    'lastModified'
  ];
  if (value.protocolVersion === 2 || value.fastFingerprint !== undefined) {
    keys.push('fastFingerprint');
    requireProtocol(isSha256(value.fastFingerprint));
  }
  if (value.fullFileSha256 !== undefined || value.protocolVersion === 1) {
    keys.push('fullFileSha256');
    requireProtocol(isSha256(value.fullFileSha256));
  }
  exactKeys(value, keys);
  requireProtocol(
    (value.protocolVersion === 1 || value.protocolVersion === 2) &&
      value.integrityBlockSize === BLOCK_BYTES &&
      isUuid(value.transferId) &&
      isUint(value.size) &&
      Math.ceil(value.size / BLOCK_BYTES) <= 0x100000000 &&
      byteString(value.name, 1024) &&
      byteString(value.mimeType, 256) &&
      isUint(value.lastModified)
  );
  return value as unknown as FileManifest;
}

export async function prepareManifest(
  file: File,
  _signal?: AbortSignal,
  _onProgress?: (bytes: number) => void,
  _onHashBuffer?: (bytes: number) => void
): Promise<FileManifest> {
  const fastFingerprint = await computeFastFingerprint(
    file,
    file.name,
    file.size,
    file.lastModified
  );
  return validateManifest({
    protocolVersion: 2,
    transferId: crypto.randomUUID(),
    size: file.size,
    fastFingerprint,
    integrityBlockSize: BLOCK_BYTES,
    name: file.name,
    mimeType: file.type,
    lastModified: file.lastModified
  });
}
