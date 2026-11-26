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

export function sliceTextSafely(text: string, partSize = TEXT_PART_SIZE): string[] {
  if (text.length > TEXT_MAX_CHARS) {
    throw new Error('TEXT_TOO_LARGE');
  }
  if (text.length === 0) {
    return [''];
  }
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + partSize, text.length);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        end--;
      }
    }
    parts.push(text.slice(start, end));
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
