import type { DataFrame, FrameLimits } from './protocol-types';
import {
  BLOCK_BYTES,
  FRAME_BYTES,
  HEADER_BYTES,
  isUint,
  isUuid,
  requireProtocol
} from './protocol-validation';
export function payloadCeiling(max: number): number {
  requireProtocol(
    max === 0 || max === Infinity || (isUint(max) && max > HEADER_BYTES),
    'PROTOCOL_UNSUPPORTED'
  );
  return Math.min(FRAME_BYTES, max === 0 ? Infinity : max) - HEADER_BYTES;
}
function uuidBytes(value: string): Uint8Array {
  requireProtocol(isUuid(value));
  return Uint8Array.from(value.replaceAll('-', '').match(/../g)!, hex => parseInt(hex, 16));
}
function readUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
export function encodeFrame(frame: DataFrame, max: number): ArrayBuffer {
  const ceiling = payloadCeiling(max);
  requireProtocol(frame.payload instanceof Uint8Array && frame.payload.length <= ceiling);
  validatePosition(frame.blockIndex, frame.offset, frame.payload.length);
  const transfer = uuidBytes(frame.transferId),
    epoch = uuidBytes(frame.epoch);
  const result = new ArrayBuffer(HEADER_BYTES + frame.payload.length),
    bytes = new Uint8Array(result),
    view = new DataView(result);
  bytes.set([80, 68, 82, 80, 1, 1, 0, 0]);
  bytes.set(transfer, 8);
  bytes.set(epoch, 24);
  view.setUint32(40, frame.blockIndex);
  view.setBigUint64(44, BigInt(frame.offset));
  view.setUint32(52, frame.payload.length);
  bytes.set(frame.payload, HEADER_BYTES);
  return result;
}
export function decodeFrame(buffer: ArrayBuffer, limits: FrameLimits): DataFrame {
  const ceiling = payloadCeiling(limits.maxMessageBytes);
  requireProtocol(
    buffer instanceof ArrayBuffer &&
      buffer.byteLength >= HEADER_BYTES &&
      buffer.byteLength <= HEADER_BYTES + ceiling &&
      isUint(limits.fileSize)
  );
  const bytes = new Uint8Array(buffer),
    view = new DataView(buffer);
  requireProtocol(
    [80, 68, 82, 80, 1, 1, 0, 0].every((value, index) => bytes[index] === value) &&
      bytes.subarray(56, 64).every(n => n === 0)
  );
  const length = view.getUint32(52),
    rawOffset = view.getBigUint64(44);
  // Reject advertised lengths/unsafe offsets before any payload view or allocation.
  requireProtocol(
    length === buffer.byteLength - HEADER_BYTES && rawOffset <= BigInt(Number.MAX_SAFE_INTEGER)
  );
  const offset = Number(rawOffset),
    blockIndex = view.getUint32(40);
  validatePosition(blockIndex, offset, length);
  requireProtocol(offset + length <= limits.fileSize);
  const transferId = readUuid(bytes.subarray(8, 24)),
    epoch = readUuid(bytes.subarray(24, 40));
  requireProtocol(
    isUuid(transferId) &&
      isUuid(epoch) &&
      transferId === limits.transferId &&
      epoch === limits.epoch,
    'STALE_OR_WRONG_TRANSFER'
  );
  return { transferId, epoch, blockIndex, offset, payload: bytes.subarray(HEADER_BYTES) };
}
