import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { BatchPermitCache } from './batch-permits';

const identity = {
  sessionId: randomUUID(),
  localActorId: randomUUID(),
  remoteActorId: randomUUID()
};
const epoch = Date.parse('2026-11-18T00:00:00Z');
const permit = (expiresAt = new Date(epoch + 10_000).toISOString()) => ({
  permitId: randomUUID(),
  batchId: randomUUID(),
  sessionId: identity.sessionId,
  senderId: identity.remoteActorId,
  receiverId: identity.localActorId,
  expiresAt
});

it('binds batch permits to live actors session and batch and consumes once', () => {
  let now = epoch;
  const cache = new BatchPermitCache(identity, () => now);
  const valid = permit();
  expect(cache.put({ ...valid, senderId: randomUUID() })).toBe(false);
  expect(cache.put({ ...valid, receiverId: randomUUID() })).toBe(false);
  expect(cache.put({ ...valid, sessionId: randomUUID() })).toBe(false);
  expect(cache.put({ ...valid, batchId: '' })).toBe(false);
  expect(cache.put(valid)).toBe(true);
  expect(cache.consume(valid.permitId, randomUUID())).toBe(false);
  expect(cache.consume(valid.permitId, valid.batchId)).toBe(true);
  expect(cache.put(valid)).toBe(false);
  expect(cache.consume(valid.permitId, valid.batchId)).toBe(false);
  const next = permit();
  expect(cache.put(next)).toBe(true);
  now += 10_000;
  expect(cache.consume(next.permitId, next.batchId)).toBe(false);
});

it('bounds retained permits', () => {
  const cache = new BatchPermitCache(identity, () => epoch);
  expect(cache.put(permit())).toBe(true);
  expect(cache.put(permit())).toBe(true);
  expect(cache.put(permit())).toBe(false);
});
