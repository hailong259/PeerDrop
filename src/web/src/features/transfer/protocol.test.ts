import { describe, it, expect } from 'vitest';
import { encodeFrame, decodeFrame, payloadCeiling, createFrameCodec } from './framing';
import { parseControl, serializeControl, encodeControlMessage } from './protocol-types';
import { validateManifest, prepareManifest } from './manifest';

const transferId = '550e8400-e29b-41d4-a716-446655440000',
  epoch = '650e8400-e29b-41d4-a716-446655440001';
const limits = { transferId, epoch, fileSize: 2 * 1048576, maxMessageBytes: 16384 };
const frame = {
  transferId,
  epoch,
  blockIndex: 0,
  offset: 0,
  payload: new Uint8Array([0, 1, 127, 255])
};
const manifest = {
  protocolVersion: 2 as const,
  transferId,
  size: 4,
  fastFingerprint: 'b'.repeat(64),
  fullFileSha256: 'a'.repeat(64),
  integrityBlockSize: 1048576 as const,
  name: 'Ảnh <script>.bin',
  mimeType: 'application/octet-stream',
  lastModified: 1
};
describe('binary protocol', () => {
  it('round_trips_binary_uuid_and_absolute_offset', () => {
    const input = { ...frame, blockIndex: 1, offset: 1048576 + 19 };
    const result = decodeFrame(encodeFrame(input, 16384), limits);
    expect(result).toEqual(input);
    expect(result.payload.buffer).toBeInstanceOf(ArrayBuffer);
  });
  it('frame_total_never_exceeds_65536', () => {
    expect(encodeFrame({ ...frame, payload: new Uint8Array(65472) }, 65536).byteLength).toBe(65536);
    expect(() => encodeFrame({ ...frame, payload: new Uint8Array(65473) }, 65536)).toThrow();
    expect(encodeFrame({ ...frame, payload: new Uint8Array(16320) }, 16384).byteLength).toBe(16384);
    expect(() => encodeFrame({ ...frame, payload: new Uint8Array(16321) }, 16384)).toThrow();
    expect(payloadCeiling(1024)).toBe(960);
    expect(payloadCeiling(0)).toBe(65472);
    expect(payloadCeiling(Infinity)).toBe(65472);
    expect(() => payloadCeiling(64)).toThrow('PROTOCOL_UNSUPPORTED');
    expect(() => encodeFrame({ ...frame, payload: new Uint8Array(961) }, 1024)).toThrow();
  });
  it('truncated_or_oversized_payload_is_rejected', () => {
    const encoded = encodeFrame(frame, 16384);
    expect(() => decodeFrame(encoded.slice(0, -1), limits)).toThrow();
    const falseLength = encoded.slice(0);
    new DataView(falseLength).setUint32(52, 0xffffffff);
    expect(() => decodeFrame(falseLength, limits)).toThrow();
    const extra = new Uint8Array(encoded.byteLength + 1);
    extra.set(new Uint8Array(encoded));
    expect(() => decodeFrame(extra.buffer, limits)).toThrow();
  });
  it('unsafe_offset_and_wrong_epoch_are_rejected', () => {
    const encoded = encodeFrame(frame, 16384);
    new DataView(encoded).setBigUint64(44, 9007199254740992n);
    expect(() => decodeFrame(encoded, limits)).toThrow();
    expect(() =>
      decodeFrame(encodeFrame(frame, 16384), { ...limits, epoch: transferId })
    ).toThrow();
    expect(() => decodeFrame(encodeFrame(frame, 16384), { ...limits, fileSize: 3 })).toThrow();
    expect(() => encodeFrame({ ...frame, offset: -1 }, 16384)).toThrow();
    expect(() => encodeFrame({ ...frame, blockIndex: 1 }, 16384)).toThrow();
    expect(() => encodeFrame({ ...frame, offset: 1048575 }, 16384)).toThrow();
  });
  it('rejects_nonzero_reserved_bytes_unknown_magic_version_and_type', () => {
    for (const offset of [0, 4, 5, 6, 7, 56, 63]) {
      const mutated = encodeFrame(frame, 16384);
      const view = new Uint8Array(mutated);
      view[offset] = (view[offset] ?? 0) ^ 2;
      expect(() => decodeFrame(mutated, limits)).toThrow();
    }
  });
  it('deterministic_malformed_lengths_and_offsets_never_escape_limits', () => {
    for (let i = 0; i < 100; i++) {
      const encoded = encodeFrame(frame, 16384);
      const view = new DataView(encoded);
      if (i % 2) view.setUint32(52, 5 + i);
      else view.setBigUint64(44, BigInt(limits.fileSize + i));
      expect(() => decodeFrame(encoded, limits)).toThrow();
    }
  });
  it('createFrameCodec_validates_limits_upfront_and_distinguishes_invalid_vs_stale_uuid_bytes', () => {
    expect(() => createFrameCodec({ ...limits, transferId: 'invalid' })).toThrow(
      'PROTOCOL_INVALID'
    );
    expect(() => createFrameCodec({ ...limits, epoch: 'invalid' })).toThrow('PROTOCOL_INVALID');
    const codec = createFrameCodec(limits);
    expect(codec.ceiling).toBe(16320);

    const encoded = codec.encode(1, 1048576 + 19, new Uint8Array([9, 8, 7]));
    const decoded = codec.decode(encoded);
    expect(decoded.transferId).toBe(transferId);
    expect(decoded.epoch).toBe(epoch);
    expect(decoded.blockIndex).toBe(1);
    expect(decoded.offset).toBe(1048576 + 19);
    expect(Array.from(decoded.payload)).toEqual([9, 8, 7]);

    // Different valid v4 UUID -> STALE_OR_WRONG_TRANSFER
    const wrongTransfer = encoded.slice(0);
    const wrongBytes = new Uint8Array(wrongTransfer);
    wrongBytes[8] = (wrongBytes[8] ?? 0) ^ 0xff;
    expect(() => codec.decode(wrongTransfer)).toThrow('STALE_OR_WRONG_TRANSFER');

    // Invalid v4 version nibble -> PROTOCOL_INVALID
    const badVersion = encoded.slice(0);
    new Uint8Array(badVersion)[14] = 0x10;
    expect(() => codec.decode(badVersion)).toThrow('PROTOCOL_INVALID');

    // Invalid v4 variant bits -> PROTOCOL_INVALID
    const badVariant = encoded.slice(0);
    new Uint8Array(badVariant)[16] = 0x00;
    expect(() => codec.decode(badVariant)).toThrow('PROTOCOL_INVALID');

    // Epoch wrong valid v4 UUID -> STALE_OR_WRONG_TRANSFER; invalid epoch v4 bits -> PROTOCOL_INVALID
    const wrongEpoch = encoded.slice(0);
    const wrongEpochBytes = new Uint8Array(wrongEpoch);
    wrongEpochBytes[24] = (wrongEpochBytes[24] ?? 0) ^ 0xff;
    expect(() => codec.decode(wrongEpoch)).toThrow('STALE_OR_WRONG_TRANSFER');

    const badEpochVersion = encoded.slice(0);
    new Uint8Array(badEpochVersion)[30] = 0x10;
    expect(() => codec.decode(badEpochVersion)).toThrow('PROTOCOL_INVALID');

    const badEpochVariant = encoded.slice(0);
    new Uint8Array(badEpochVariant)[32] = 0x00;
    expect(() => codec.decode(badEpochVariant)).toThrow('PROTOCOL_INVALID');

    // > 4 GiB offset round-trip (exercises high 32-bit word > 0)
    const largeCodec = createFrameCodec({
      ...limits,
      fileSize: 5 * 1024 ** 3
    });
    const largeOffset = 4096 * 1048576 + 19;
    const largeDecoded = largeCodec.decode(
      largeCodec.encode(4096, largeOffset, new Uint8Array([42]))
    );
    expect(largeDecoded.blockIndex).toBe(4096);
    expect(largeDecoded.offset).toBe(largeOffset);
    expect(Array.from(largeDecoded.payload)).toEqual([42]);
  });
});
describe('bounded control and manifest', () => {
  it('unsupported_protocol_and_unbounded_control_json_are_rejected', () => {
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'HELLO',
          protocolVersion: 3,
          epoch,
          maxMessageBytes: 16384,
          integrityBlockSize: 1048576
        })
      )
    ).toThrow();
    expect(() => parseControl(' '.repeat(8193))).toThrow();
    expect(() => parseControl(JSON.stringify({ type: 'UNKNOWN' }))).toThrow();
    expect(() => parseControl('{')).toThrow();
  });
  it('control_round_trip_and_untrusted_display_metadata_are_validated', () => {
    const offer = { type: 'FILE_OFFER' as const, epoch, manifest, permitId: epoch };
    expect(parseControl(serializeControl(offer))).toEqual(offer);
    expect(validateManifest(manifest)).toEqual(manifest);
    expect(() => validateManifest({ ...manifest, name: 'é'.repeat(513) })).toThrow();
    expect(() => validateManifest({ ...manifest, mimeType: 'x'.repeat(257) })).toThrow();
    expect(() => validateManifest({ ...manifest, size: Number.MAX_SAFE_INTEGER + 1 })).toThrow();
    expect(() => validateManifest({ ...manifest, fullFileSha256: 'wrong' })).toThrow();
    expect(() => validateManifest({ ...manifest, fastFingerprint: 'wrong' })).toThrow();
    expect(() => validateManifest({ ...manifest, integrityBlockSize: 2 })).toThrow();
    expect(() => parseControl(serializeControl(offer).replace('"size":4', '"size":-1'))).toThrow();
  });
  it('validates_manifest_with_fast_fingerprint_and_optional_sha256', () => {
    const v2Manifest = {
      protocolVersion: 2 as const,
      transferId,
      size: 10,
      fastFingerprint: 'b'.repeat(64),
      integrityBlockSize: 1048576 as const,
      name: 'test.bin',
      mimeType: 'application/octet-stream',
      lastModified: 123
    };
    expect(validateManifest(v2Manifest)).toEqual(v2Manifest);
    const v1Manifest = {
      ...v2Manifest,
      protocolVersion: 1 as const,
      fullFileSha256: 'c'.repeat(64)
    };
    expect(validateManifest(v1Manifest)).toEqual(v1Manifest);
    const invalidVersion = { ...v2Manifest, protocolVersion: 3 };
    expect(() => validateManifest(invalidVersion)).toThrow();
    const missingFp = { ...v2Manifest };
    delete (missingFp as Record<string, unknown>).fastFingerprint;
    expect(() => validateManifest(missingFp)).toThrow();
  });
  it('validates_FILE_END_requires_valid_fullFileSha256', () => {
    const validFileEnd = {
      type: 'FILE_END' as const,
      epoch,
      transferId,
      fullFileSha256: 'd'.repeat(64)
    };
    expect(parseControl(JSON.stringify(validFileEnd))).toEqual(validFileEnd);
    expect(() => parseControl(JSON.stringify({ type: 'FILE_END', epoch, transferId }))).toThrow();
    expect(() =>
      parseControl(JSON.stringify({ type: 'FILE_END', epoch, transferId, fullFileSha256: 'short' }))
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'FILE_END',
          epoch,
          transferId,
          fullFileSha256: 'd'.repeat(64),
          extra: 1
        })
      )
    ).toThrow();
  });
  it('validates_FILE_VERIFIED_message', () => {
    const verified = { type: 'FILE_VERIFIED' as const, epoch, transferId };
    expect(parseControl(JSON.stringify(verified))).toEqual(verified);
    expect(() => parseControl(JSON.stringify({ ...verified, extra: true }))).toThrow();
  });
  it('prepareManifest_generates_valid_v2_manifest_with_fastFingerprint', async () => {
    const file = new File(['test content for manifest generation'], 'sample.txt', {
      type: 'text/plain',
      lastModified: 1700000000
    });
    const m = await prepareManifest(file);
    expect(m.protocolVersion).toBe(2);
    expect(m.name).toBe('sample.txt');
    expect(m.size).toBe(file.size);
    expect(m.fastFingerprint).toHaveLength(64);
    expect(m.fullFileSha256).toBeUndefined();
    expect(validateManifest(m)).toEqual(m);
  });
  it('validates_legacy_v1_manifest_without_fastFingerprint', () => {
    const legacyV1 = {
      protocolVersion: 1 as const,
      transferId,
      size: 4,
      fullFileSha256: 'a'.repeat(64),
      integrityBlockSize: 1048576 as const,
      name: 'legacy.bin',
      mimeType: 'application/octet-stream',
      lastModified: 1
    };
    expect(validateManifest(legacyV1)).toEqual(legacyV1);
  });
  it('rejects_invalid_control_offsets_stages_and_extra_fields', () => {
    for (const value of [
      { type: 'CHECKPOINT_ACK', epoch, transferId, durableOffset: -1, creditBytes: 4194304 },
      {
        type: 'BLOCK_BEGIN',
        epoch,
        transferId,
        index: 0,
        offset: 0,
        length: 1048577,
        sha256: 'a'.repeat(64)
      },
      {
        type: 'TRANSFER_PROGRESS',
        epoch,
        transferId,
        stage: 'saved-ish',
        bytesReceived: 4,
        durableOffset: 4,
        totalBytes: 4
      },
      { type: 'FILE_END', epoch, transferId, fullFileSha256: 'd'.repeat(64), cookie: 'secret' },
      { type: 'FILE_END', epoch, transferId }
    ])
      expect(() => parseControl(JSON.stringify(value))).toThrow();
  });
  it('validates_RESUME_AVAILABLE_bounds_and_fields', () => {
    const valid = {
      type: 'RESUME_AVAILABLE' as const,
      epoch,
      files: [{ transferId, name: 'video.mp4', size: 2048, durableOffset: 1024 }]
    };
    expect(parseControl(serializeControl(valid))).toEqual(valid);
    expect(() => parseControl(JSON.stringify({ ...valid, extra: 1 }))).toThrow();
    expect(() =>
      parseControl(JSON.stringify({ type: 'RESUME_AVAILABLE', epoch, files: 'not-an-array' }))
    ).toThrow();
    expect(() =>
      parseControl(JSON.stringify({ type: 'RESUME_AVAILABLE', epoch, files: [] }))
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: Array.from({ length: 17 }, (_, i) => ({
            transferId: `550e8400-e29b-41d4-a716-4466554400${i.toString(16).padStart(2, '0')}`,
            name: 'a',
            size: 10,
            durableOffset: 0
          }))
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [
            { transferId, name: 'a', size: 10, durableOffset: 0 },
            { transferId, name: 'b', size: 20, durableOffset: 5 }
          ]
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [{ transferId, name: 'a', size: 10, durableOffset: 11 }]
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [{ transferId, name: 'a', size: 10, durableOffset: -1 }]
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [{ transferId, name: 'a', size: 10 }]
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [{ transferId, name: 'a', size: 10, durableOffset: 0, extra: 1 }]
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [{ transferId: 'not-uuid', name: 'a', size: 10, durableOffset: 0 }]
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [{ transferId, name: 'a', size: -1, durableOffset: 0 }]
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [{ transferId, name: 'a', size: 0x100000000 * 1048576 + 1, durableOffset: 0 }]
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [{ transferId, name: 'x'.repeat(1025), size: 10, durableOffset: 0 }]
        })
      )
    ).toThrow();
    expect(() =>
      parseControl(
        JSON.stringify({
          type: 'RESUME_AVAILABLE',
          epoch,
          files: [{ transferId, name: 'é'.repeat(513), size: 10, durableOffset: 0 }]
        })
      )
    ).toThrow();
  });
  it('validates_PING_and_PONG_keepalive_messages', () => {
    const ping = { type: 'PING' as const, epoch };
    const pong = { type: 'PONG' as const, epoch };
    expect(parseControl(serializeControl(ping))).toEqual(ping);
    expect(parseControl(serializeControl(pong))).toEqual(pong);
    expect(() => parseControl(JSON.stringify({ ...ping, extra: 1 }))).toThrow();
    expect(() => parseControl(JSON.stringify({ ...pong, transferId }))).toThrow();
    expect(() => parseControl(JSON.stringify({ type: 'PING', epoch: 'invalid' }))).toThrow();
  });
  it('encodeControlMessage_enforces_byte_limits_and_returns_utf8_byteLength', () => {
    const ping = { type: 'PING' as const, epoch };
    const encoded = encodeControlMessage(ping, 8192);
    expect(encoded.json).toBe(JSON.stringify(ping));
    expect(encoded.byteLength).toBe(new TextEncoder().encode(encoded.json).length);

    expect(() => encodeControlMessage(ping, 10)).toThrow('PROTOCOL_UNSUPPORTED');

    const oversized = {
      type: 'ERROR' as const,
      epoch,
      transferId,
      code: 'A'.repeat(8200)
    };
    expect(() => encodeControlMessage(oversized, 65536)).toThrow('CONTROL_TOO_LARGE');

    const invalidOffer = {
      type: 'FILE_OFFER' as const,
      epoch,
      permitId: epoch,
      manifest: { ...manifest, size: -1 }
    };
    expect(() => encodeControlMessage(invalidOffer, 8192)).toThrow('PROTOCOL_INVALID');

    // Multi-byte UTF-8 message: byteLength > string.length and slow-path exceeding maxBytes
    const utf8Offer = {
      type: 'FILE_OFFER' as const,
      epoch,
      permitId: epoch,
      manifest: { ...manifest, name: 'Ả'.repeat(200) }
    };
    const utf8Encoded = encodeControlMessage(utf8Offer, 8192);
    expect(utf8Encoded.byteLength).toBeGreaterThan(utf8Encoded.json.length);
    expect(() => encodeControlMessage(utf8Offer, utf8Encoded.byteLength - 1)).toThrow(
      'PROTOCOL_UNSUPPORTED'
    );
    expect(() => encodeControlMessage(ping, Number.NaN)).toThrow('PROTOCOL_UNSUPPORTED');
  });
});
