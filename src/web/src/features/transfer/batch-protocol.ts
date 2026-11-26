import { BATCH_MAX_FILES, type BatchMessage } from './batch-types';
import {
  BLOCK_BYTES,
  CONTROL_BYTES,
  byteString,
  exactKeys,
  isObject,
  isUint,
  isUuid,
  requireProtocol
} from './protocol-validation';

export function parseBatchValue(value: unknown): BatchMessage {
  requireProtocol(isObject(value) && isUuid(value.batchId) && isUuid(value.epoch));
  const keys = ['type', 'epoch', 'batchId'];
  switch (value.type) {
    case 'BATCH_OFFER': {
      requireProtocol(
        isUuid(value.permitId) &&
          Array.isArray(value.entries) &&
          value.entries.length >= 1 &&
          value.entries.length <= 32
      );
      const seen = new Set<string>();
      let total = 0;
      for (const entry of value.entries) {
        requireProtocol(isObject(entry) && isUuid(entry.transferId) && !seen.has(entry.transferId));
        exactKeys(entry, ['transferId', 'name', 'size']);
        requireProtocol(
          byteString(entry.name, 1024) &&
            isUint(entry.size) &&
            Math.ceil(entry.size / BLOCK_BYTES) <= 0x100000000
        );
        seen.add(entry.transferId);
        total += entry.size;
        requireProtocol(Number.isSafeInteger(total));
      }
      keys.push('permitId', 'entries');
      break;
    }
    case 'BATCH_OFFER_START':
      requireProtocol(
        isUuid(value.permitId) &&
          isUint(value.totalFiles) &&
          value.totalFiles >= 1 &&
          value.totalFiles <= BATCH_MAX_FILES &&
          isUint(value.totalBytes) &&
          isUint(value.partsCount) &&
          value.partsCount >= 1 &&
          value.partsCount <= BATCH_MAX_FILES &&
          value.partsCount <= value.totalFiles
      );
      keys.push('permitId', 'totalFiles', 'totalBytes', 'partsCount');
      break;
    case 'BATCH_OFFER_PART': {
      requireProtocol(
        isUint(value.partIndex) &&
          value.partIndex < BATCH_MAX_FILES &&
          Array.isArray(value.entries) &&
          value.entries.length >= 1 &&
          value.entries.length <= 50
      );
      const ids = new Set<string>();
      for (const entry of value.entries) {
        requireProtocol(isObject(entry) && isUuid(entry.transferId) && !ids.has(entry.transferId));
        ids.add(entry.transferId);
        exactKeys(entry, ['transferId', 'name', 'size']);
        requireProtocol(
          byteString(entry.name, 1024) &&
            isUint(entry.size) &&
            Math.ceil(entry.size / BLOCK_BYTES) <= 0x100000000
        );
      }
      keys.push('partIndex', 'entries');
      break;
    }
    case 'BATCH_OFFER_COMMIT':
      break;
    case 'BATCH_ACCEPT':
    case 'BATCH_CANCEL':
    case 'BATCH_DONE':
      break;
    case 'BATCH_REJECT':
      requireCode(value.code);
      keys.push('code');
      break;
    case 'BATCH_FILE_SAVED':
      requireProtocol(isUuid(value.transferId));
      requireIndex(value.index);
      keys.push('transferId', 'index');
      if ('holdQueue' in value) {
        requireProtocol(value.holdQueue === true);
        keys.push('holdQueue');
      }
      break;
    case 'BATCH_STOP':
      if ('index' in value) {
        requireIndex(value.index);
        keys.push('index');
      }
      if ('code' in value) {
        requireCode(value.code);
        keys.push('code');
      }
      if ('reason' in value) {
        requireCode(value.reason);
        keys.push('reason');
      }
      requireProtocol(keys.includes('code') || keys.includes('reason'));
      break;
    case 'BATCH_CONTINUE':
      if ('index' in value) {
        requireIndex(value.index);
        keys.push('index');
      }
      break;
    case 'BATCH_RESUME':
      requireProtocol(
        Array.isArray(value.completedIndices) && value.completedIndices.every(isUint)
      );
      keys.push('completedIndices');
      if ('nextIndex' in value) {
        requireIndex(value.nextIndex);
        keys.push('nextIndex');
      }
      break;
    default:
      throw new Error('PROTOCOL_UNSUPPORTED');
  }
  exactKeys(value, keys);
  return value as unknown as BatchMessage;
}

function requireCode(value: unknown) {
  requireProtocol(typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value));
}
function requireIndex(value: unknown) {
  requireProtocol(isUint(value) && value < BATCH_MAX_FILES);
}
export function parseBatchMessage(raw: string, negotiatedMax: number): BatchMessage {
  requireProtocol(byteString(raw, Math.min(CONTROL_BYTES, negotiatedMax)), 'CONTROL_TOO_LARGE');
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('PROTOCOL_INVALID');
  }
  return parseBatchValue(value);
}
export function serializeBatchMessage(message: BatchMessage, negotiatedMax: number): string {
  const raw = JSON.stringify(message);
  parseBatchMessage(raw, negotiatedMax);
  return raw;
}
