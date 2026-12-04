export const BLOCK_BYTES = 1048576 as const;
export const FRAME_BYTES = 65536;
export const HEADER_BYTES = 64;
export const CONTROL_BYTES = 8192;
export const CREDIT_BYTES = 8 * BLOCK_BYTES;
const utf8Encoder = new TextEncoder();
export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}
export function requireProtocol(value: unknown, code = 'PROTOCOL_INVALID'): asserts value {
  if (!value) throw new Error(code);
}
export function isUint(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
export function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  );
}
export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
export function byteString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && utf8ByteLength(value) <= max;
}
export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function exactKeys(value: Record<string, unknown>, keys: string[]) {
  requireProtocol(
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
  );
}
