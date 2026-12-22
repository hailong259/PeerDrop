import {
  CONTROL_BYTES,
  byteString,
  exactKeys,
  isObject,
  isUint,
  isUuid,
  requireProtocol
} from './protocol-validation';

export const TEXT_PART_SIZE = 3_000;
export const TEXT_MAX_CHARS = 6_000_000;

export type TextIdentity = { epoch: string; textId: string };
export type TextOfferMessage = TextIdentity & {
  type: 'TEXT_OFFER';
  totalChars: number;
  totalParts: number;
  timestamp: number;
};
export type TextChunkMessage = TextIdentity & {
  type: 'TEXT_CHUNK';
  partIndex: number;
  payload: string;
};
export type TextAckMessage = TextIdentity & {
  type: 'TEXT_ACK';
  success: boolean;
};
export type TextMessage = TextOfferMessage | TextChunkMessage | TextAckMessage;

export const TEXT_MAX_CHUNK_BYTES = CONTROL_BYTES - 256;

const utf8Encoder = new TextEncoder();

function jsonEscapedUtf8Bytes(chunk: string): number {
  const escaped = JSON.stringify(chunk);
  // Exclude surrounding quotes added by JSON.stringify.
  return utf8Encoder.encode(escaped).byteLength - 2;
}

export function sliceTextSafely(
  text: string,
  partSize = TEXT_PART_SIZE,
  maxChunkBytes = TEXT_MAX_CHUNK_BYTES
): string[] {
  if (text.length > TEXT_MAX_CHARS) {
    throw new Error('TEXT_TOO_LARGE');
  }
  if (text.length === 0) {
    return [''];
  }
  const safePartSize = Math.max(1, partSize);
  const safeMaxBytes = Math.max(16, Math.min(maxChunkBytes, TEXT_MAX_CHUNK_BYTES));
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + safePartSize, text.length);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        end--;
      }
    }
    if (end <= start) {
      const code = text.charCodeAt(start);
      end = code >= 0xd800 && code <= 0xdbff && start + 1 < text.length ? start + 2 : start + 1;
    }
    let slice = text.slice(start, end);
    if (jsonEscapedUtf8Bytes(slice) > safeMaxBytes) {
      let lo = start + 1;
      let hi = end;
      let best = start + 1;
      while (lo <= hi) {
        let mid = (lo + hi) >> 1;
        if (mid < text.length) {
          const prev = text.charCodeAt(mid - 1);
          if (prev >= 0xd800 && prev <= 0xdbff) {
            mid = mid > lo ? mid - 1 : Math.min(text.length, mid + 1);
          }
        }
        if (jsonEscapedUtf8Bytes(text.slice(start, mid)) <= safeMaxBytes) {
          best = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      // Guarantee forward progress even for a surrogate pair.
      const firstCode = text.charCodeAt(start);
      if (
        best <= start + 1 &&
        firstCode >= 0xd800 &&
        firstCode <= 0xdbff &&
        start + 1 < text.length
      ) {
        best = start + 2;
      }
      end = best;
      slice = text.slice(start, end);
    }
    parts.push(slice);
    start = end;
  }
  return parts;
}

export function parseTextValue(value: unknown): TextMessage {
  requireProtocol(
    isObject(value) && isUuid(value.epoch) && isUuid(value.textId) && typeof value.type === 'string'
  );
  const keys = ['type', 'epoch', 'textId'];
  switch (value.type) {
    case 'TEXT_OFFER':
      requireProtocol(
        isUint(value.totalChars) &&
          value.totalChars <= TEXT_MAX_CHARS &&
          isUint(value.totalParts) &&
          value.totalParts > 0 &&
          isUint(value.timestamp)
      );
      keys.push('totalChars', 'totalParts', 'timestamp');
      break;
    case 'TEXT_CHUNK':
      requireProtocol(isUint(value.partIndex) && typeof value.payload === 'string');
      keys.push('partIndex', 'payload');
      break;
    case 'TEXT_ACK':
      requireProtocol(typeof value.success === 'boolean');
      keys.push('success');
      break;
    default:
      throw new Error('PROTOCOL_UNSUPPORTED');
  }
  exactKeys(value, keys);
  return value as unknown as TextMessage;
}

export function serializeTextMessage(message: TextMessage, negotiatedMax: number): string {
  const raw = JSON.stringify(message);
  requireProtocol(byteString(raw, Math.min(CONTROL_BYTES, negotiatedMax)), 'CONTROL_TOO_LARGE');
  parseTextValue(JSON.parse(raw));
  return raw;
}
