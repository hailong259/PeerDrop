import { validateManifest } from './manifest';
import { parseBatchValue } from './batch-protocol';
import type { BatchMessage } from './batch-types';
import { parseTextValue } from './text-protocol';
import type { TextMessage } from './text-protocol';
import {
  BLOCK_BYTES,
  CONTROL_BYTES,
  CREDIT_BYTES,
  FRAME_BYTES,
  byteString,
  exactKeys,
  isObject,
  isSha256,
  isUint,
  isUuid,
  requireProtocol,
  utf8ByteLength
} from './protocol-validation';
export interface FileManifest {
  protocolVersion: 1 | 2;
  transferId: string;
  size: number;
  fastFingerprint?: string;
  fullFileSha256?: string;
  integrityBlockSize: 1048576;
  name: string;
  mimeType: string;
  lastModified: number;
}
export interface DataFrame {
  transferId: string;
  epoch: string;
  blockIndex: number;
  offset: number;
  payload: Uint8Array;
}
export interface FrameLimits {
  transferId: string;
  epoch: string;
  fileSize: number;
  maxMessageBytes: number;
}
export type TransferStage =
  | 'idle'
  | 'preparing'
  | 'awaiting-consent'
  | 'transferring'
  | 'recovering'
  | 'paused'
  | 'verifying'
  | 'verified'
  | 'exporting'
  | 'export-pending'
  | 'saved'
  | 'cancelled'
  | 'failed';
export const transferStages: readonly TransferStage[] = [
  'idle',
  'preparing',
  'awaiting-consent',
  'transferring',
  'recovering',
  'paused',
  'verifying',
  'verified',
  'exporting',
  'export-pending',
  'saved',
  'cancelled',
  'failed'
];
export interface TransferProgress {
  transferId: string;
  stage: TransferStage;
  bytesQueued: number;
  bytesReceived: number;
  durableOffset: number;
  totalBytes: number;
  bytesPerSecond: number | null;
  etaSeconds: number | null;
  updatedAt: number;
}
export interface ResumeAvailableEntry {
  transferId: string;
  name: string;
  size: number;
  durableOffset: number;
}
type FileIdentity = { epoch: string; transferId: string };
export type ControlMessage =
  | BatchMessage
  | TextMessage
  | {
      type: 'HELLO' | 'ACCEPT_PROTOCOL';
      epoch: string;
      protocolVersion: 1 | 2;
      maxMessageBytes: number;
      integrityBlockSize: 1048576;
    }
  | { type: 'PING' | 'PONG'; epoch: string }
  | { type: 'RESUME_AVAILABLE'; epoch: string; files: ResumeAvailableEntry[] }
  | { type: 'FILE_OFFER'; epoch: string; manifest: FileManifest; permitId: string }
  | {
      type: 'RESUME_OFFER';
      epoch: string;
      manifest: FileManifest;
      permitId: string;
      durableOffset: number;
    }
  | (FileIdentity & { type: 'FILE_ACCEPT'; durableOffset: number; creditBytes: number })
  | (FileIdentity & {
      type: 'RESUME_ACCEPT';
      permitId: string;
      durableOffset: number;
      creditBytes: number;
    })
  | (FileIdentity & { type: 'FILE_REJECT'; code: string })
  | (FileIdentity & {
      type: 'BLOCK_BEGIN';
      index: number;
      offset: number;
      length: number;
      sha256: string;
    })
  | (FileIdentity & { type: 'BLOCK_END'; index: number })
  | (FileIdentity & { type: 'CHECKPOINT_ACK'; durableOffset: number; creditBytes: number })
  | (FileIdentity & {
      type: 'TRANSFER_PROGRESS';
      bytesReceived: number;
      durableOffset: number;
      totalBytes: number;
      stage: TransferStage;
    })
  | (FileIdentity & { type: 'FILE_END'; fullFileSha256: string })
  | (FileIdentity & { type: 'FILE_VERIFIED' })
  | (FileIdentity & { type: 'PAUSE'; paused: boolean })
  | (FileIdentity & { type: 'CANCEL'; keepPartial: boolean })
  | (FileIdentity & { type: 'ERROR'; code: string });

export function parseControl(json: string, maxControlBytes = CONTROL_BYTES): ControlMessage {
  requireProtocol(byteString(json, Math.min(CONTROL_BYTES, maxControlBytes)), 'CONTROL_TOO_LARGE');
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('PROTOCOL_INVALID');
  }
  requireProtocol(isObject(value) && isUuid(value.epoch) && typeof value.type === 'string');
  if (value.type.startsWith('BATCH_')) return parseBatchValue(value);
  if (value.type.startsWith('TEXT_')) return parseTextValue(value);
  const keys = ['type', 'epoch'];
  if (value.type === 'HELLO' || value.type === 'ACCEPT_PROTOCOL') {
    requireProtocol(
      (value.protocolVersion === 1 || value.protocolVersion === 2) &&
        value.integrityBlockSize === BLOCK_BYTES &&
        isUint(value.maxMessageBytes) &&
        value.maxMessageBytes > 64 &&
        value.maxMessageBytes <= FRAME_BYTES,
      'PROTOCOL_UNSUPPORTED'
    );
    keys.push('protocolVersion', 'maxMessageBytes', 'integrityBlockSize');
  } else if (value.type === 'PING' || value.type === 'PONG') {
    // Keepalive frames only carry type and epoch.
  } else if (value.type === 'RESUME_AVAILABLE') {
    requireProtocol(
      Array.isArray(value.files) && value.files.length >= 1 && value.files.length <= 16
    );
    const seen = new Set<string>();
    for (const item of value.files) {
      requireProtocol(
        isObject(item) &&
          isUuid(item.transferId) &&
          !seen.has(item.transferId) &&
          byteString(item.name, 1024) &&
          isUint(item.size) &&
          Math.ceil(item.size / BLOCK_BYTES) <= 0x100000000 &&
          isUint(item.durableOffset) &&
          item.durableOffset <= item.size
      );
      exactKeys(item, ['transferId', 'name', 'size', 'durableOffset']);
      seen.add(item.transferId);
    }
    keys.push('files');
  } else if (value.type === 'FILE_OFFER' || value.type === 'RESUME_OFFER') {
    validateManifest(value.manifest);
    requireProtocol(isUuid(value.permitId));
    keys.push('manifest', 'permitId');
    if (value.type === 'RESUME_OFFER') {
      requireProtocol(
        isUint(value.durableOffset) && value.durableOffset <= (value.manifest as FileManifest).size
      );
      keys.push('durableOffset');
    }
  } else {
    requireProtocol(isUuid(value.transferId));
    keys.push('transferId');
    switch (value.type) {
      case 'FILE_ACCEPT':
      case 'RESUME_ACCEPT':
      case 'CHECKPOINT_ACK':
        requireProtocol(
          isUint(value.durableOffset) &&
            isUint(value.creditBytes) &&
            value.creditBytes > 0 &&
            value.creditBytes <= CREDIT_BYTES
        );
        keys.push('durableOffset', 'creditBytes');
        break;
      case 'BLOCK_BEGIN':
        requireProtocol(
          isUint(value.index) &&
            value.index <= 0xffffffff &&
            isUint(value.offset) &&
            value.offset === value.index * BLOCK_BYTES &&
            isUint(value.length) &&
            value.length > 0 &&
            value.length <= BLOCK_BYTES &&
            isSha256(value.sha256)
        );
        keys.push('index', 'offset', 'length', 'sha256');
        break;
      case 'BLOCK_END':
        requireProtocol(isUint(value.index) && value.index <= 0xffffffff);
        keys.push('index');
        break;
      case 'TRANSFER_PROGRESS':
        requireProtocol(
          isUint(value.bytesReceived) &&
            isUint(value.durableOffset) &&
            isUint(value.totalBytes) &&
            value.durableOffset <= value.bytesReceived &&
            value.bytesReceived <= value.totalBytes &&
            transferStages.includes(value.stage as TransferStage)
        );
        keys.push('bytesReceived', 'durableOffset', 'totalBytes', 'stage');
        break;
      case 'FILE_REJECT':
      case 'ERROR':
        requireProtocol(
          typeof value.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value.code)
        );
        keys.push('code');
        break;
      case 'CANCEL':
        requireProtocol(typeof value.keepPartial === 'boolean');
        keys.push('keepPartial');
        break;
      case 'PAUSE':
        requireProtocol(typeof value.paused === 'boolean');
        keys.push('paused');
        break;
      case 'FILE_END':
        requireProtocol(isSha256(value.fullFileSha256));
        keys.push('fullFileSha256');
        break;
      case 'FILE_VERIFIED':
        break;
      default:
        throw new Error('PROTOCOL_UNSUPPORTED');
    }
  }
  if (value.type === 'RESUME_ACCEPT') {
    requireProtocol(isUuid(value.permitId));
    keys.push('permitId');
  }
  exactKeys(value, keys);
  return value as unknown as ControlMessage;
}
const FAST_OUTBOUND_TYPES: ReadonlySet<ControlMessage['type']> = new Set([
  'PING',
  'PONG',
  'BLOCK_BEGIN',
  'BLOCK_END',
  'CHECKPOINT_ACK',
  'TRANSFER_PROGRESS',
  'FILE_ACCEPT',
  'FILE_REJECT',
  'FILE_END',
  'FILE_VERIFIED',
  'PAUSE',
  'CANCEL',
  'ERROR'
]);

export function encodeControlMessage(
  value: ControlMessage,
  maxBytes = CONTROL_BYTES
): { json: string; byteLength: number } {
  const json = JSON.stringify(value);
  requireProtocol(json.length <= CONTROL_BYTES, 'CONTROL_TOO_LARGE');
  const byteLength = utf8ByteLength(json);
  requireProtocol(byteLength <= CONTROL_BYTES, 'CONTROL_TOO_LARGE');
  if (!FAST_OUTBOUND_TYPES.has(value.type)) {
    parseControl(json);
  }
  if (!(byteLength <= maxBytes)) throw new Error('PROTOCOL_UNSUPPORTED');
  return { json, byteLength };
}

export function serializeControl(value: ControlMessage): string {
  const json = JSON.stringify(value);
  parseControl(json);
  return json;
}
