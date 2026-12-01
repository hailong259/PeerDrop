import { it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { hashBlobInChunks } from './hash-core';
import { hashSource } from './hashing';

it('incremental_hash_matches_known_sha256_with_bounded_reads', async () => {
  const bytes = new Uint8Array(3 * 1048576 + 37);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 17) % 256;
  const source = new Blob([bytes]);
  const reads: number[] = [];
  const tracked = {
    size: source.size,
    slice: (start: number, end: number) => {
      reads.push(end - start);
      return source.slice(start, end);
    }
  } as Blob;
  const progress: number[] = [];
  expect(await hashBlobInChunks(tracked, new AbortController().signal, n => progress.push(n))).toBe(
    createHash('sha256').update(bytes).digest('hex')
  );
  expect(Math.max(...reads)).toBe(1048576);
  expect(reads).toHaveLength(4);
  expect(progress.at(-1)).toBe(source.size);
});
it('empty_file_has_correct_hash', async () => {
  expect(await hashBlobInChunks(new Blob([]), new AbortController().signal, () => {})).toBe(
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
});
it('reports_only_live_hash_buffers_and_releases_them_on_abort', async () => {
  const controller = new AbortController(),
    live: number[] = [];
  await expect(
    hashBlobInChunks(
      new Blob([new Uint8Array(1048577)]),
      controller.signal,
      bytes => {
        if (bytes > 0) controller.abort();
      },
      bytes => live.push(bytes)
    )
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(Math.max(...live)).toBe(1048576);
  expect(live.at(-1)).toBe(0);
});
it('cancel_stops_before_any_further_read', async () => {
  const controller = new AbortController();
  controller.abort();
  let reads = 0;
  const source = {
    size: 1048576,
    slice: () => {
      reads++;
      return new Blob([]);
    }
  } as unknown as Blob;
  await expect(hashBlobInChunks(source, controller.signal, () => {})).rejects.toMatchObject({
    name: 'AbortError'
  });
  expect(reads).toBe(0);
});
it('source_read_failure_is_not_a_successful_partial_hash', async () => {
  const source = {
    size: 3,
    slice: () => ({
      arrayBuffer: async () => {
        throw new Error('read failed');
      }
    })
  } as unknown as Blob;
  await expect(hashBlobInChunks(source, new AbortController().signal, () => {})).rejects.toThrow(
    'read failed'
  );
});
it('aborted_worker_is_terminated_and_queued_progress_is_ignored', async () => {
  class FakeWorker {
    static latest: FakeWorker;
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    onmessageerror?: () => void;
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
      FakeWorker.latest = this;
    }
  }
  vi.stubGlobal('Worker', FakeWorker);
  try {
    const controller = new AbortController(),
      progress: number[] = [];
    const result = hashSource(new Blob(['source']), controller.signal, n => progress.push(n));
    const worker = FakeWorker.latest;
    worker.onmessage!({ data: { kind: 'progress', bytes: 0 } });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminate).toHaveBeenCalledOnce();
    worker.onmessage!({ data: { kind: 'progress', bytes: 6 } });
    expect(progress).toEqual([0]);
  } finally {
    vi.unstubAllGlobals();
  }
});
