import { describe, it, expect } from 'vitest';
import { serializeBatchMessage } from './batch-protocol';
import { CONTROL_BYTES } from './protocol-validation';
import type { BatchEntry } from './batch-types';

describe('batch-scale multipart manifest', () => {
  it('part_with_50_entries_fits_comfortably_inside_CONTROL_BYTES', () => {
    const entries: BatchEntry[] = Array.from({ length: 50 }, (_, i) => ({
      transferId: `00000000-0000-4000-8000-${i.toString().padStart(12, '0')}`,
      name: `photo_${i}.jpg`,
      size: 1024 * 1024
    }));
    const raw = serializeBatchMessage(
      {
        type: 'BATCH_OFFER_PART',
        epoch: '11111111-1111-4111-8111-111111111111',
        batchId: '22222222-2222-4222-8222-222222222222',
        partIndex: 0,
        entries
      },
      CONTROL_BYTES
    );
    expect(new TextEncoder().encode(raw).length).toBeLessThan(CONTROL_BYTES);
  });
});
