import { describe, it, expect } from 'vitest';
import { sliceTextSafely, parseTextValue, serializeTextMessage } from './text-protocol';
import { CONTROL_BYTES } from './protocol-validation';

describe('text-protocol', () => {
  const epoch = '11111111-1111-4111-8111-111111111111';
  const textId = '22222222-2222-4222-8222-222222222222';

  it('sliceTextSafely_splits_text_into_3000_char_parts_and_fits_control_bytes', () => {
    const text = 'a'.repeat(7500);
    const parts = sliceTextSafely(text, 3000);
    expect(parts).toHaveLength(3);
    const [p0 = '', , p2 = ''] = parts;
    expect(p0.length).toBe(3000);
    expect(p2.length).toBe(1500);

    const serialized = serializeTextMessage(
      {
        type: 'TEXT_CHUNK',
        epoch,
        textId,
        partIndex: 0,
        payload: p0
      },
      CONTROL_BYTES
    );
    expect(new TextEncoder().encode(serialized).length).toBeLessThan(CONTROL_BYTES);
  });

  it('sliceTextSafely_backs_off_boundary_on_surrogate_high_code_point', () => {
    const emoji = '🔥'; // 2 UTF-16 code units (\uD83D\uDD25)
    const text = 'a'.repeat(2999) + emoji + 'b'.repeat(10);
    const parts = sliceTextSafely(text, 3000);
    const [p0 = '', p1 = ''] = parts;
    expect(p0.length).toBe(2999);
    expect(p0.endsWith('a')).toBe(true);
    expect(p1.startsWith(emoji)).toBe(true);
  });

  it('sliceTextSafely_throws_when_exceeding_6_million_characters', () => {
    expect(() => sliceTextSafely('a'.repeat(6_000_001))).toThrow('TEXT_TOO_LARGE');
  });

  it('parseTextValue_validates_and_serializes_roundtrip', () => {
    const offer = {
      type: 'TEXT_OFFER' as const,
      epoch,
      textId,
      totalChars: 100,
      totalParts: 1,
      timestamp: 12345
    };
    const json = serializeTextMessage(offer, CONTROL_BYTES);
    const parsed = parseTextValue(JSON.parse(json));
    expect(parsed).toEqual(offer);
  });

  it('sliceTextSafely_bounds_vietnamese_cjk_and_control_chars_within_CONTROL_BYTES', () => {
    const samples = [
      'ệ'.repeat(3500),
      '漢字'.repeat(2000),
      '\u0000'.repeat(2000),
      '\\"'.repeat(2000)
    ];
    for (const sample of samples) {
      const parts = sliceTextSafely(sample);
      expect(parts.join('')).toBe(sample);
      for (let i = 0; i < parts.length; i++) {
        const serialized = serializeTextMessage(
          { type: 'TEXT_CHUNK', epoch, textId, partIndex: i, payload: parts[i]! },
          CONTROL_BYTES
        );
        expect(new TextEncoder().encode(serialized).byteLength).toBeLessThanOrEqual(CONTROL_BYTES);
      }
    }
  });
});
