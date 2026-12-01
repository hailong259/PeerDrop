import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { parseBatchMessage, serializeBatchMessage } from './batch-protocol';
import { BATCH_MAX_FILES } from './batch-types';

const entry = () => ({ transferId: randomUUID(), name: 'Ảnh.bin', size: 0 });
const offer = () => ({
  type: 'BATCH_OFFER' as const,
  epoch: randomUUID(),
  batchId: randomUUID(),
  permitId: randomUUID(),
  entries: [entry()]
});

it('round trips ordered offers and requires exact message fields', () => {
  const message = offer();
  const raw = serializeBatchMessage(message, 8192);
  expect(parseBatchMessage(raw, 8192)).toEqual(message);
  expect(() => parseBatchMessage(JSON.stringify({ ...message, files: [] }), 8192)).toThrow(
    'PROTOCOL_INVALID'
  );
  expect(() => parseBatchMessage(raw, 64)).toThrow('CONTROL_TOO_LARGE');
});

it('rejects empty oversized or duplicate batches before acceptance', () => {
  const message = offer();
  for (const entries of [
    [],
    Array.from({ length: 33 }, entry),
    [message.entries[0], message.entries[0]],
    [{ ...entry(), name: 'ộ'.repeat(350) }],
    [{ ...entry(), size: Number.MAX_SAFE_INTEGER }]
  ]) {
    expect(() => parseBatchMessage(JSON.stringify({ ...message, entries }), 8192)).toThrow(
      'PROTOCOL_INVALID'
    );
  }
});

it('requires file identity and an in-range index for a saved receipt', () => {
  const { epoch, batchId, entries } = offer();
  const message = {
    type: 'BATCH_FILE_SAVED',
    epoch,
    batchId,
    index: 0,
    transferId: entries[0]!.transferId
  };
  expect(parseBatchMessage(JSON.stringify(message), 8192)).toEqual(message);
  expect(() =>
    parseBatchMessage(JSON.stringify({ ...message, index: BATCH_MAX_FILES }), 8192)
  ).toThrow('PROTOCOL_INVALID');
});

it('round trips BATCH_RESUME with completedIndices', () => {
  const { epoch, batchId } = offer();
  const message = { type: 'BATCH_RESUME' as const, epoch, batchId, completedIndices: [0, 1] };
  const raw = serializeBatchMessage(message, 8192);
  expect(parseBatchMessage(raw, 8192)).toEqual(message);
});

it('rejects unbounded or duplicate multipart offer chunks', () => {
  const { epoch, batchId, permitId } = offer();
  expect(() =>
    parseBatchMessage(
      JSON.stringify({
        type: 'BATCH_OFFER_START',
        epoch,
        batchId,
        permitId,
        totalFiles: 2,
        totalBytes: 100,
        partsCount: 3
      }),
      8192
    )
  ).toThrow('PROTOCOL_INVALID');

  expect(() =>
    parseBatchMessage(
      JSON.stringify({
        type: 'BATCH_OFFER_START',
        epoch,
        batchId,
        permitId,
        totalFiles: 2,
        totalBytes: 100,
        partsCount: BATCH_MAX_FILES + 1
      }),
      8192
    )
  ).toThrow('PROTOCOL_INVALID');

  const dup = entry();
  expect(() =>
    parseBatchMessage(
      JSON.stringify({
        type: 'BATCH_OFFER_PART',
        epoch,
        batchId,
        partIndex: 0,
        entries: [dup, dup]
      }),
      8192
    )
  ).toThrow('PROTOCOL_INVALID');

  expect(() =>
    parseBatchMessage(
      JSON.stringify({
        type: 'BATCH_OFFER_PART',
        epoch,
        batchId,
        partIndex: BATCH_MAX_FILES,
        entries: [entry()]
      }),
      8192
    )
  ).toThrow('PROTOCOL_INVALID');
});
