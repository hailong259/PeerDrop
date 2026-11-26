import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const SLICE_SIZE = 1048576; // 1MB

async function readBlobBuffer(blob: Blob): Promise<Uint8Array> {
  try {
    return new Uint8Array(await blob.arrayBuffer());
  } catch (err) {
    if (typeof FileReader !== 'undefined') {
      return new Promise<Uint8Array>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (reader.result instanceof ArrayBuffer) {
            resolve(new Uint8Array(reader.result));
          } else {
            reject(new Error('FileReader did not return ArrayBuffer'));
          }
        };
        reader.onerror = () => reject(reader.error || new Error('FileReader error'));
        reader.readAsArrayBuffer(blob);
      });
    }
    throw err;
  }
}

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
    try {
      const bytes = await readBlobBuffer(file);
      hasher.update(bytes);
    } catch {
      // If reading buffer fails, metadata still provides fingerprint entropy
    }
  } else {
    // Read head slice sequentially
    try {
      const headBytes = await readBlobBuffer(file.slice(0, SLICE_SIZE));
      hasher.update(headBytes);
    } catch {
      // If head slice fails, continue to tail or metadata
    }

    // Read tail slice sequentially (defensive for non-seekable streams on mobile)
    try {
      const tailBytes = await readBlobBuffer(file.slice(actualSize - SLICE_SIZE, actualSize));
      hasher.update(tailBytes);
    } catch {
      // On non-seekable streams / ContentProviders (Android pipes), seeking to tail fails.
      // Fall back gracefully by reading the next sequential slice if possible.
      try {
        const nextSlice = await readBlobBuffer(
          file.slice(SLICE_SIZE, Math.min(actualSize, 2 * SLICE_SIZE))
        );
        hasher.update(nextSlice);
      } catch {
        // Metadata + head bytes is already collision-resistant
      }
    }
  }

  return bytesToHex(hasher.digest());
}
