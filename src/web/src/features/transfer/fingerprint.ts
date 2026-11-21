import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

const SLICE_SIZE = 1048576; // 1MB

export async function computeFastFingerprint(
  file: Blob,
  name: string,
  size: number,
  lastModified: number
): Promise<string> {
  const hasher = sha256.create();
  const meta = new TextEncoder().encode(`${name}\0${size}\0${lastModified}\0`);
  hasher.update(meta);

  if (size <= 2 * SLICE_SIZE) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    hasher.update(bytes);
  } else {
    const head = new Uint8Array(await file.slice(0, SLICE_SIZE).arrayBuffer());
    const tail = new Uint8Array(await file.slice(size - SLICE_SIZE, size).arrayBuffer());
    hasher.update(head);
    hasher.update(tail);
  }

  return bytesToHex(hasher.digest());
}
