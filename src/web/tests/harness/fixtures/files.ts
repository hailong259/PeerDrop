import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function hashFileOnDisk(filename: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename, { highWaterMark: 1048576 }))
    hash.update(chunk);
  return hash.digest('hex');
}
export async function createFileFixture(
  directory: string,
  size: number,
  name = 'fixture.bin',
  seed = 17
) {
  if (!Number.isSafeInteger(size) || size < 0 || path.basename(name) !== name)
    throw new Error('Invalid fixture');
  await fs.mkdir(directory, { recursive: true });
  const filename = path.join(directory, name);
  const file = await fs.open(filename, 'wx');
  try {
    const block = Buffer.alloc(1048576);
    for (let i = 0; i < block.length; i++) block[i] = (i * 31 + seed) % 256;
    for (let offset = 0; offset < size; offset += block.length) {
      const length = Math.min(block.length, size - offset);
      let written = 0;
      while (written < length) {
        const result = await file.write(block, written, length - written, offset + written);
        if (result.bytesWritten === 0) throw new Error('Fixture short write');
        written += result.bytesWritten;
      }
    }
  } finally {
    await file.close();
  }
  return { path: filename, size, sha256: await hashFileOnDisk(filename) };
}
