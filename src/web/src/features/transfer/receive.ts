import { BLOCK_BYTES, CREDIT_BYTES } from './protocol-validation';
import type { DataFrame, FileManifest } from './protocol-types';
export class ReceiveBlock {
  readonly bytes: Uint8Array;
  private filled = 0;
  constructor(
    readonly index: number,
    readonly offset: number,
    readonly length: number,
    readonly hash: string,
    manifest: FileManifest,
    durableOffset: number,
    expectedOffset = durableOffset
  ) {
    if (
      index !== Math.floor(expectedOffset / BLOCK_BYTES) ||
      offset !== expectedOffset ||
      length !== Math.min(BLOCK_BYTES, manifest.size - offset) ||
      length <= 0
    )
      throw new Error('BLOCK_SEQUENCE_INVALID');
    this.bytes = new Uint8Array(length);
  }
  append(frame: DataFrame, durableOffset: number) {
    if (
      frame.blockIndex !== this.index ||
      frame.offset !== this.offset + this.filled ||
      this.filled + frame.payload.length > this.length ||
      frame.offset + frame.payload.length - durableOffset > CREDIT_BYTES
    )
      throw new Error('FRAME_SEQUENCE_INVALID');
    this.bytes.set(frame.payload, this.filled);
    this.filled += frame.payload.length;
  }
  finish(index: number) {
    if (index !== this.index || this.filled !== this.length) throw new Error('BLOCK_INCOMPLETE');
    return this.bytes;
  }
}
