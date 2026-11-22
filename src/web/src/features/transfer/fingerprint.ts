import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

const SLICE_SIZE = 1048576; // 1MB

export async function computeFastFingerprint(
  file: Blob,
  name: string,
  size: number,
  lastModified: number
): Promise<string> {
  const actualSize = Number.isSafeInteger(size) && size >= 0 ? size : file.size;
  const hasher = sha256.create();
  const meta = new TextEncoder().encode(`${name}\0${actualSize}\0${lastModified}\0`);
  hasher.update(meta);

  if (actualSize <= 2 * SLICE_SIZE) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    hasher.update(bytes);
  } else {
    const [headBuf, tailBuf] = await Promise.all([
      file.slice(0, SLICE_SIZE).arrayBuffer(),
      file.slice(actualSize - SLICE_SIZE, actualSize).arrayBuffer()
    ]);
    hasher.update(new Uint8Array(headBuf));
    hasher.update(new Uint8Array(tailBuf));
  }

  return bytesToHex(hasher.digest());
}
