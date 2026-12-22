import type { DataFrame, FrameLimits } from './protocol-types';
import {
  BLOCK_BYTES,
  FRAME_BYTES,
  HEADER_BYTES,
  isUint,
  isUuid,
  requireProtocol
} from './protocol-validation';

const MAGIC_WORD_0 = 0x50445250; // "PDRP"
const MAGIC_WORD_1 = 0x01010000; // version=1, type=1, flags=0, reserved=0
const MAX_SAFE_OFFSET_HIGH = 0x1fffff;
const UINT32_MOD = 0x100000000;
const UUID_CACHE_LIMIT = 32;
const uuidBytesCache = new Map<string, Uint8Array>();

export interface FrameCodec {
  readonly ceiling: number;
  encode(blockIndex: number, offset: number, payload: Uint8Array): ArrayBuffer;
  decode(buffer: ArrayBuffer): DataFrame;
}

export function payloadCeiling(max: number): number {
  requireProtocol(
    max === 0 || max === Infinity || (isUint(max) && max > HEADER_BYTES),
    'PROTOCOL_UNSUPPORTED'
  );
  // RFC 8841: absent/0/Infinity a=max-message-size defaults safely to 65536 (guards w3c/webrtc-pc#3116).
  const safeMax = max === 0 || max === Infinity ? 65536 : max;
  return Math.min(FRAME_BYTES, safeMax) - HEADER_BYTES;
}

function uuidBytes(value: string): Uint8Array {
  const cached = uuidBytesCache.get(value);
  if (cached) {
    uuidBytesCache.delete(value);
    uuidBytesCache.set(value, cached);
    return cached;
  }
  requireProtocol(isUuid(value));
  const clean = value.replaceAll('-', '');
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  if (uuidBytesCache.size >= UUID_CACHE_LIMIT) {
    const oldest = uuidBytesCache.keys().next().value;
    if (oldest !== undefined) uuidBytesCache.delete(oldest);
  }
  uuidBytesCache.set(value, bytes);
  return bytes;
}

function isUuidV4Bytes(bytes: Uint8Array, offset: number): boolean {
  return (bytes[offset + 6]! & 0xf0) === 0x40 && (bytes[offset + 8]! & 0xc0) === 0x80;
}

function bytesEqual16(bytes: Uint8Array, offset: number, expected: Uint8Array): boolean {
  for (let i = 0; i < 16; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

function validatePosition(index: number, offset: number, length: number) {
  requireProtocol(
    isUint(index) &&
      index <= 0xffffffff &&
      isUint(offset) &&
      Math.floor(offset / BLOCK_BYTES) === index &&
      length > 0 &&
      (offset % BLOCK_BYTES) + length <= BLOCK_BYTES &&
      Number.isSafeInteger(offset + length)
  );
}

function writeEncodedFrame(
  transferBytes: Uint8Array,
  epochBytes: Uint8Array,
  ceiling: number,
  blockIndex: number,
  offset: number,
  payload: Uint8Array
): ArrayBuffer {
  requireProtocol(payload instanceof Uint8Array && payload.length <= ceiling);
  validatePosition(blockIndex, offset, payload.length);
  const result = new ArrayBuffer(HEADER_BYTES + payload.length);
  const bytes = new Uint8Array(result);
  const view = new DataView(result);
  view.setUint32(0, MAGIC_WORD_0);
  view.setUint32(4, MAGIC_WORD_1);
  bytes.set(transferBytes, 8);
  bytes.set(epochBytes, 24);
  view.setUint32(40, blockIndex);
  view.setUint32(44, Math.floor(offset / UINT32_MOD));
  view.setUint32(48, offset >>> 0);
  view.setUint32(52, payload.length);
  bytes.set(payload, HEADER_BYTES);
  return result;
}

function readDecodedFrame(
  buffer: ArrayBuffer,
  transferId: string,
  epoch: string,
  transferBytes: Uint8Array,
  epochBytes: Uint8Array,
  fileSize: number,
  ceiling: number
): DataFrame {
  requireProtocol(
    buffer instanceof ArrayBuffer &&
      buffer.byteLength >= HEADER_BYTES &&
      buffer.byteLength <= HEADER_BYTES + ceiling &&
      isUint(fileSize)
  );
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  requireProtocol(
    view.getUint32(0) === MAGIC_WORD_0 &&
      view.getUint32(4) === MAGIC_WORD_1 &&
      view.getUint32(56) === 0 &&
      view.getUint32(60) === 0
  );
  const length = view.getUint32(52);
  const high = view.getUint32(44);
  const low = view.getUint32(48);
  // Reject advertised lengths/unsafe offsets before any payload view or allocation.
  requireProtocol(length === buffer.byteLength - HEADER_BYTES && high <= MAX_SAFE_OFFSET_HIGH);
  const offset = high * UINT32_MOD + low;
  const blockIndex = view.getUint32(40);
  validatePosition(blockIndex, offset, length);
  requireProtocol(offset + length <= fileSize);
  requireProtocol(isUuidV4Bytes(bytes, 8) && isUuidV4Bytes(bytes, 24));
  requireProtocol(
    bytesEqual16(bytes, 8, transferBytes) && bytesEqual16(bytes, 24, epochBytes),
    'STALE_OR_WRONG_TRANSFER'
  );
  return { transferId, epoch, blockIndex, offset, payload: bytes.subarray(HEADER_BYTES) };
}

export function createFrameCodec(limits: FrameLimits): FrameCodec {
  requireProtocol(isUint(limits.fileSize));
  const ceiling = payloadCeiling(limits.maxMessageBytes);
  const transferBytes = uuidBytes(limits.transferId);
  const epochBytes = uuidBytes(limits.epoch);
  const { transferId, epoch, fileSize } = limits;
  return {
    ceiling,
    encode(blockIndex, offset, payload) {
      return writeEncodedFrame(transferBytes, epochBytes, ceiling, blockIndex, offset, payload);
    },
    decode(buffer) {
      return readDecodedFrame(
        buffer,
        transferId,
        epoch,
        transferBytes,
        epochBytes,
        fileSize,
        ceiling
      );
    }
  };
}

export function encodeFrame(frame: DataFrame, max: number): ArrayBuffer {
  const ceiling = payloadCeiling(max);
  return writeEncodedFrame(
    uuidBytes(frame.transferId),
    uuidBytes(frame.epoch),
    ceiling,
    frame.blockIndex,
    frame.offset,
    frame.payload
  );
}

export function decodeFrame(buffer: ArrayBuffer, limits: FrameLimits): DataFrame {
  const ceiling = payloadCeiling(limits.maxMessageBytes);
  return readDecodedFrame(
    buffer,
    limits.transferId,
    limits.epoch,
    uuidBytes(limits.transferId),
    uuidBytes(limits.epoch),
    limits.fileSize,
    ceiling
  );
}
