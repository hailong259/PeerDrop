/**
 * Property test (bugfix spec `android-wifi-transfer-reliability`, task 7.2).
 *
 * Property 2: Auto-resume candidate selection.
 * For any set of `TransferRecord`s and any current remote actor ID, `selectAutoResumeCandidate`
 * returns nothing or the record with the greatest `updatedAt` (ties: smallest `transferId`) among
 * records whose stage is `transferring`, `paused` or `recovering`, whose `durableOffset < size`,
 * and whose `remoteActorId` equals the current actor.
 *
 * **Validates: Requirements 2.2, 2.9, 3.4**
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { TransferRecord } from '../storage/storage-types';
import { selectAutoResumeCandidate } from './auto-resume';
import { transferStages } from './protocol-types';

const BLOCK = 1048576;
const ACTORS = ['peer-a', 'peer-b', 'peer-c'] as const;
const RESUMABLE = new Set(['transferring', 'paused', 'recovering']);

const actorArb = fc.constantFrom<string | undefined>(...ACTORS, '', undefined);

const recordArb = fc
  .record({
    transferId: fc.uuid(),
    stage: fc.constantFrom(...transferStages),
    size: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 12 * BLOCK })),
    offsetRatio: fc.oneof(fc.constant(1), fc.double({ min: 0, max: 1, noNaN: true })),
    updatedAt: fc.oneof(fc.constantFrom(100, 200, 300), fc.integer({ min: 0, max: 1000 })),
    remoteActorId: actorArb
  })
  .map(({ transferId, stage, size, offsetRatio, updatedAt, remoteActorId }) => {
    const durableOffset = Math.min(size, Math.floor(size * offsetRatio));
    const rec: TransferRecord = {
      schemaVersion: 1,
      manifest: {
        protocolVersion: 2,
        transferId,
        size,
        integrityBlockSize: BLOCK,
        name: `${transferId}.bin`,
        mimeType: 'application/octet-stream',
        lastModified: 1
      },
      checkpoint: { durableOffset, nextBlockIndex: Math.ceil(durableOffset / BLOCK) },
      stage,
      updatedAt,
      locator: `${transferId}.part`
    };
    if (remoteActorId !== undefined) rec.remoteActorId = remoteActorId;
    return rec;
  });

const recordsArb = fc.uniqueArray(recordArb, {
  maxLength: 12,
  selector: r => r.manifest.transferId
});

function oracle(records: readonly TransferRecord[], actor: string): TransferRecord | null {
  if (actor === '') return null;
  const eligible = records.filter(
    r =>
      r.remoteActorId === actor &&
      RESUMABLE.has(r.stage) &&
      r.checkpoint.durableOffset < r.manifest.size
  );
  const sorted = [...eligible].sort(
    (x, y) => y.updatedAt - x.updatedAt || (x.manifest.transferId < y.manifest.transferId ? -1 : 1)
  );
  return sorted[0] ?? null;
}

describe('selectAutoResumeCandidate (Property 2)', () => {
  it('returns the newest eligible same-actor record, or null', async () => {
    await fc.assert(
      fc.property(recordsArb, fc.constantFrom(...ACTORS, ''), (records, actor) => {
        const snapshot = structuredClone(records);
        const order = [...records];

        const result = selectAutoResumeCandidate(records, actor);

        expect(records).toEqual(snapshot);
        records.forEach((r, i) => expect(r).toBe(order[i]));
        expect(result).toBe(oracle(records, actor));
        if (result) {
          expect(records).toContain(result);
          expect(RESUMABLE.has(result.stage)).toBe(true);
          expect(result.remoteActorId).toBe(actor);
          expect(result.checkpoint.durableOffset).toBeLessThan(result.manifest.size);
        }
      }),
      { numRuns: 100 }
    );
  });
});
