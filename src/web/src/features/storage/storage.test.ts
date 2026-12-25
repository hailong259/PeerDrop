import { it, expect, vi } from 'vitest';
import { OpfsClient } from './opfs-client';
import { createHash } from 'node:crypto';
import { DurableStorage } from './storage-engine';
import type {
  JournalPort,
  StorageIo,
  LockedFile,
  TransferRecord,
  BlockRecord
} from './storage-types';

const blockBytes = 1048576,
  id = '550e8400-e29b-41d4-a716-446655440000';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function fixture() {
  const events: string[] = [],
    records = new Map<string, TransferRecord>(),
    blocks = new Map<number, BlockRecord>();
  let data = new Uint8Array(0),
    locked = false,
    shortWrite = 65536,
    quota = false,
    zeroWrite = false,
    holdCommit: Promise<void> | undefined;
  let readCount = 0;
  const journal: JournalPort = {
    get: async id => structuredClone(records.get(id) ?? null),
    list: async () => structuredClone([...records.values()]),
    put: async record => {
      records.set(id, structuredClone(record));
    },
    block: async (_id, index) => structuredClone(blocks.get(index) ?? null),
    commit: (record, block) => journal.commitMany(record, [block]),
    commitMany: async (record, list) => {
      await holdCommit;
      for (const block of list) blocks.set(block.index, structuredClone(block));
      records.set(id, structuredClone(record));
      events.push('journal-commit');
    },
    rollback: async record => {
      for (const index of blocks.keys())
        if (index >= record.checkpoint.nextBlockIndex) blocks.delete(index);
      records.set(id, structuredClone(record));
    },
    remove: async () => {
      records.delete(id);
      blocks.clear();
    }
  };
  const io: StorageIo = {
    open: async () => {
      if (locked) throw new Error('STORAGE_LOCKED');
      locked = true;
      const file: LockedFile = {
        read: (bytes, offset) => {
          readCount++;
          const n = Math.max(0, Math.min(bytes.length, data.length - offset));
          bytes.set(data.subarray(offset, offset + n));
          return n;
        },
        write: (bytes, offset) => {
          if (quota) throw new DOMException('quota', 'QuotaExceededError');
          if (zeroWrite) return 0;
          const n = Math.min(shortWrite, bytes.length);
          if (data.length < offset + n) {
            const next = new Uint8Array(offset + n);
            next.set(data);
            data = next;
          }
          data.set(bytes.subarray(0, n), offset);
          return n;
        },
        flush: () => {
          events.push('flush');
        },
        size: () => data.length,
        truncate: size => {
          data = data.slice(0, size);
        },
        closeHandle: () => {},
        snapshot: async () => new File([data], id),
        release: async () => {
          locked = false;
        }
      };
      return file;
    },
    remove: async () => {
      data = new Uint8Array(0);
    }
  };
  const a = new Uint8Array(blockBytes).fill(31),
    b = new Uint8Array(blockBytes).fill(47);
  const manifest = {
    protocolVersion: 1 as const,
    transferId: id,
    size: 2 * blockBytes,
    fastFingerprint: 'b'.repeat(64),
    fullFileSha256: createHash('sha256').update(a).update(b).digest('hex'),
    integrityBlockSize: 1048576 as const,
    name: 'display.bin',
    mimeType: '',
    lastModified: 1
  };
  const make = (boundary?: (name: string) => void | Promise<void>) =>
    new DurableStorage(
      io,
      journal,
      boundary ??
        (phase => {
          if (phase === 'hash' || phase === 'write-complete') events.push(phase);
        })
    );
  return {
    events,
    records,
    blocks,
    journal,
    io,
    a,
    b,
    manifest,
    make,
    get data() {
      return data;
    },
    get readCount() {
      return readCount;
    },
    corrupt: () => {
      const targetIndex = blockBytes + 1;
      if (targetIndex < data.length) {
        data[targetIndex] = (data[targetIndex] ?? 0) ^ 1;
      }
    },
    truncate: (n: number) => {
      data = data.slice(0, n);
    },
    setQuota: () => {
      quota = true;
    },
    setZero: () => {
      zeroWrite = true;
    },
    hold: (value: Promise<void>) => {
      holdCommit = value;
    },
    setShort: (n: number) => {
      shortWrite = n;
    }
  };
}
it('ack_checkpoint_is_available_only_after_hash_write_flush_and_journal_commit', async () => {
  const f = fixture(),
    store = f.make();
  await store.create(f.manifest);
  f.events.length = 0;
  let release!: () => void;
  f.hold(new Promise<void>(r => (release = r)));
  let complete = false;
  const commit = store.commitBlock(id, 0, f.a, hash(f.a)).then(value => {
    complete = true;
    f.events.push('checkpoint-return');
    return value;
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(complete).toBe(false);
  expect((await f.journal.get(id))!.checkpoint.durableOffset).toBe(0);
  release();
  expect((await commit).durableOffset).toBe(blockBytes);
  expect(f.events).toEqual([
    'hash',
    'write-complete',
    'flush',
    'journal-commit',
    'checkpoint-return'
  ]);
  expect(f.data).toEqual(f.a);
});
it('short_write_is_completed_before_flush', async () => {
  const f = fixture(),
    store = f.make();
  await store.create(f.manifest);
  f.events.length = 0;
  await store.commitBlock(id, 0, f.a, hash(f.a));
  expect(f.data).toEqual(f.a);
  expect(f.events.indexOf('write-complete')).toBeLessThan(f.events.indexOf('flush'));
});
it('crash_after_flush_before_journal_rolls_back_tail', async () => {
  const f = fixture();
  let crash = false;
  const store = f.make(phase => {
    if (crash && phase === 'flush') throw new Error('crash');
  });
  await store.create(f.manifest);
  await store.commitBlock(id, 0, f.a, hash(f.a));
  crash = true;
  await expect(store.commitBlock(id, 1, f.b, hash(f.b))).rejects.toThrow('crash');
  await store.close(id);
  const recovered = await f.make().recover(id);
  expect(recovered.checkpoint.durableOffset).toBe(blockBytes);
  expect(f.data.length).toBe(blockBytes);
});
it.each(['short', 'corrupt'])('committed_metadata_with_%s_file_rolls_back_prefix', async mode => {
  const f = fixture(),
    store = f.make();
  await store.create(f.manifest);
  await store.commitBlock(id, 0, f.a, hash(f.a));
  await store.commitBlock(id, 1, f.b, hash(f.b));
  await store.close(id);
  if (mode === 'short') f.truncate(blockBytes + 5);
  else f.corrupt();
  const recovered = await f.make().recover(id);
  expect(recovered.checkpoint).toEqual({ durableOffset: blockBytes, nextBlockIndex: 1 });
  expect(f.data.length).toBe(blockBytes);
  expect(f.blocks.has(1)).toBe(false);
});
it('second_writer_cannot_lock_same_transfer', async () => {
  const f = fixture(),
    one = f.make(),
    two = f.make();
  await one.create(f.manifest);
  await expect(two.recover(id)).rejects.toThrow('STORAGE_LOCKED');
  await one.close(id);
  expect((await two.recover(id)).checkpoint.durableOffset).toBe(0);
});
it('quota_error_keeps_previous_checkpoint', async () => {
  const f = fixture(),
    store = f.make();
  await store.create(f.manifest);
  await store.commitBlock(id, 0, f.a, hash(f.a));
  f.setQuota();
  await expect(store.commitBlock(id, 1, f.b, hash(f.b))).rejects.toMatchObject({
    name: 'QuotaExceededError'
  });
  expect((await f.journal.get(id))!.checkpoint.durableOffset).toBe(blockBytes);
});
it('zero_write_fails_without_looping_or_acknowledging', async () => {
  const f = fixture(),
    store = f.make();
  await store.create(f.manifest);
  f.setZero();
  await expect(store.commitBlock(id, 0, f.a, hash(f.a))).rejects.toThrow('STORAGE_WRITE_FAILED');
  expect((await f.journal.get(id))!.checkpoint.durableOffset).toBe(0);
});
it('hash_mismatch_never_writes_or_commits', async () => {
  const f = fixture(),
    store = f.make();
  await store.create(f.manifest);
  f.events.length = 0;
  await expect(store.commitBlock(id, 0, f.a, '0'.repeat(64))).rejects.toThrow(
    'BLOCK_HASH_MISMATCH'
  );
  expect(f.data.length).toBe(0);
  expect(f.blocks.size).toBe(0);
});
it('reports_bounded_live_storage_read_buffers_during_full_verification', async () => {
  const f = fixture(),
    live: number[] = [];
  const store = new DurableStorage(f.io, f.journal, undefined, bytes => live.push(bytes));
  await store.create(f.manifest);
  await store.commitBlock(id, 0, f.a, hash(f.a));
  await store.commitBlock(id, 1, f.b, hash(f.b));
  expect(await store.verify(id)).toBe(true);
  expect(Math.max(...live)).toBe(1048576);
  expect(live.at(-1)).toBe(0);
});
it('verify_with_matching_computed_hash_avoids_reading_file', async () => {
  const f = fixture(),
    allocations: number[] = [];
  const store = new DurableStorage(f.io, f.journal, undefined, bytes => allocations.push(bytes));
  await store.create(f.manifest);
  await store.commitBlock(id, 0, f.a, hash(f.a));
  await store.commitBlock(id, 1, f.b, hash(f.b));
  allocations.length = 0;

  const expectedSha256 = f.manifest.fullFileSha256!;
  const computedSha256 = expectedSha256;
  const result = await store.verify(id, expectedSha256, computedSha256);

  expect(result).toBe(true);
  expect(allocations).toHaveLength(0);
  expect(f.readCount).toBe(0);

  const record = (await f.journal.get(id))!;
  expect(record.stage).toBe('verified');
  expect(record.manifest.fullFileSha256).toBe(expectedSha256);
});
it('verify_computes_and_populates_sha_when_neither_expected_nor_manifest_has_hash', async () => {
  const f = fixture(),
    store = f.make();
  const manifestV2 = {
    protocolVersion: 2 as const,
    transferId: id,
    size: f.manifest.size,
    fastFingerprint: 'b'.repeat(64),
    integrityBlockSize: 1048576 as const,
    name: 'display.bin',
    mimeType: '',
    lastModified: 1
  };
  await store.create(manifestV2);
  await store.commitBlock(id, 0, f.a, hash(f.a));
  await store.commitBlock(id, 1, f.b, hash(f.b));

  const valid = await store.verify(id);
  expect(valid).toBe(true);
  const record = (await store.get(id))!;
  expect(record.stage).toBe('verified');
  expect(record.manifest.fullFileSha256).toBe(f.manifest.fullFileSha256);
});
it('verify_with_mismatched_computed_hash_falls_back_to_opfs_read_and_fails_if_hash_differs', async () => {
  const f = fixture(),
    allocations: number[] = [];
  const store = new DurableStorage(f.io, f.journal, undefined, bytes => allocations.push(bytes));
  await store.create(f.manifest);
  await store.commitBlock(id, 0, f.a, hash(f.a));
  await store.commitBlock(id, 1, f.b, hash(f.b));
  allocations.length = 0;

  // Expected is wrong hash
  const wrongHash = '0'.repeat(64);
  const result = await store.verify(id, wrongHash, '1'.repeat(64));

  expect(result).toBe(false);
  expect(allocations.length).toBeGreaterThan(0);
  expect(f.readCount).toBeGreaterThan(0);

  const record = (await f.journal.get(id))!;
  expect(record.stage).toBe('failed');
  expect(record.manifest.fullFileSha256).toBe(wrongHash);
});
it('verify_falls_back_to_reading_opfs_when_computed_hash_is_undefined', async () => {
  const f = fixture(),
    allocations: number[] = [];
  const store = new DurableStorage(f.io, f.journal, undefined, bytes => allocations.push(bytes));
  const expectedSha256 = f.manifest.fullFileSha256!;
  const manifestV2 = {
    protocolVersion: 2 as const,
    transferId: id,
    size: f.manifest.size,
    fastFingerprint: 'b'.repeat(64),
    integrityBlockSize: 1048576 as const,
    name: 'display.bin',
    mimeType: '',
    lastModified: 1
  };
  await store.create(manifestV2);
  await store.commitBlock(id, 0, f.a, hash(f.a));
  await store.commitBlock(id, 1, f.b, hash(f.b));
  allocations.length = 0;

  const result = await store.verify(id, expectedSha256, undefined);

  expect(result).toBe(true);
  expect(allocations.length).toBeGreaterThan(0);
  expect(f.readCount).toBeGreaterThan(0);

  const record = (await f.journal.get(id))!;
  expect(record.stage).toBe('verified');
  expect(record.manifest.fullFileSha256).toBe(expectedSha256);
});
it('interrupt_terminates_pending_worker_and_reopens_a_fresh_rpc_channel', async () => {
  class TestWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    onmessageerror?: () => void;
    postMessage = vi.fn();
    terminate = vi.fn();
  }
  const workers: TestWorker[] = [];
  const client = new OpfsClient(() => {
    const worker = new TestWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  try {
    const pending = client.verify(id).catch(error => (error as { code: string }).code);
    await client.interrupt(id);
    expect(await pending).toBe('STORAGE_INTERRUPTED');
    expect(workers[0]?.terminate).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(2);
    const secondWorker = workers[1]!;
    const query = client.get(id);
    const request = secondWorker.postMessage.mock.calls.at(-1)![0];
    secondWorker.onmessage!({ data: { id: request.id, value: null } });
    expect(await query).toBeNull();
  } finally {
    client.dispose();
  }
});
it('flushes_periodically_on_large_transfers_and_on_final_block', async () => {
  const f = fixture(),
    store = f.make();
  const blocks = Array.from({ length: 10 }, (_, i) =>
    new Uint8Array(blockBytes).fill((i + 1) % 251)
  );
  const fullHash = blocks
    .reduce((acc, chunk) => acc.update(chunk), createHash('sha256'))
    .digest('hex');
  const manifest = { ...f.manifest, size: 10 * blockBytes, fullFileSha256: fullHash };
  await store.create(manifest);
  f.events.length = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    await store.commitBlock(id, i, block, hash(block));
  }
  const flushCount = f.events.filter(event => event === 'flush').length;
  expect(flushCount).toBe(4); // indices 0, 1, 7, 9 (last block)
  expect(await store.verify(id)).toBe(true);
});
it('caches_active_record_across_commitBlock_calls_and_evicts_on_close', async () => {
  const f = fixture(),
    store = f.make();
  const getSpy = vi.spyOn(f.journal, 'get');
  await store.create(f.manifest);
  getSpy.mockClear();

  await store.commitBlock(id, 0, f.a, hash(f.a));
  await store.commitBlock(id, 1, f.b, hash(f.b));
  expect(getSpy).not.toHaveBeenCalled();

  await store.close(id);
  const recovered = await store.recover(id);
  expect(getSpy).toHaveBeenCalledOnce();
  expect(recovered.checkpoint.durableOffset).toBe(2 * blockBytes);
});

it('create_stores_remote_actor_and_later_writes_keep_it', async () => {
  const f = fixture(),
    store = f.make(),
    actor = '850e8400-e29b-41d4-a716-446655440003';
  expect((await store.create(f.manifest, { remoteActorId: actor })).remoteActorId).toBe(actor);
  expect(f.records.get(id)?.remoteActorId).toBe(actor);
  await store.commitBlock(id, 0, f.a, hash(f.a));
  await store.setStage(id, 'paused');
  expect(f.records.get(id)?.remoteActorId).toBe(actor);
  await store.close(id);
  expect((await f.make().get(id))?.remoteActorId).toBe(actor);
});

it('set_remote_actor_persists_to_journal_and_active_cache', async () => {
  const f = fixture(),
    store = f.make(),
    actor = '950e8400-e29b-41d4-a716-446655440004';
  await store.create(f.manifest);
  expect(f.records.get(id)).not.toHaveProperty('remoteActorId');
  expect((await store.setRemoteActor(id, actor)).remoteActorId).toBe(actor);
  expect(f.records.get(id)?.remoteActorId).toBe(actor);
  // The cached record carries the actor into the next block commit.
  await store.commitBlock(id, 0, f.a, hash(f.a));
  expect(f.records.get(id)?.remoteActorId).toBe(actor);
});

it('rejects_invalid_remote_actor_without_writing', async () => {
  const f = fixture(),
    store = f.make();
  for (const remoteActorId of ['', 'x'.repeat(129), 7 as unknown as string])
    await expect(store.create(f.manifest, { remoteActorId })).rejects.toThrow(
      'STORAGE_ACTOR_INVALID'
    );
  expect(f.records.size).toBe(0);
  await store.create(f.manifest);
  await expect(store.setRemoteActor(id, '')).rejects.toThrow('STORAGE_ACTOR_INVALID');
  expect(f.records.get(id)).not.toHaveProperty('remoteActorId');
});

it('loads_and_resumes_a_record_written_without_remote_actor', async () => {
  const f = fixture(),
    writer = f.make();
  await writer.create(f.manifest);
  await writer.commitBlock(id, 0, f.a, hash(f.a));
  await writer.close(id);
  const legacy = f.records.get(id)!;
  expect(Object.keys(legacy).sort()).toEqual(
    ['checkpoint', 'locator', 'manifest', 'schemaVersion', 'stage', 'updatedAt'].sort()
  );
  const store = f.make(),
    recovered = await store.recover(id);
  expect(recovered.checkpoint.durableOffset).toBe(blockBytes);
  expect(recovered.remoteActorId).toBeUndefined();
  await store.commitBlock(id, 1, f.b, hash(f.b));
  expect(await store.verify(id)).toBe(true);
});

it('opfs_client_passes_create_options_and_remote_actor_to_worker', () => {
  const postMessage = vi.fn(),
    worker = { postMessage, terminate: vi.fn() } as unknown as Worker,
    client = new OpfsClient(() => worker),
    f = fixture();
  try {
    for (const pending of [
      client.create(f.manifest),
      client.create(f.manifest, { remoteActorId: 'peer' }),
      client.setRemoteActor(id, 'peer')
    ])
      pending.catch(() => {});
    expect(postMessage.mock.calls.map(([message]) => [message.op, message.args])).toEqual([
      ['create', [f.manifest]],
      ['create', [f.manifest, { remoteActorId: 'peer' }]],
      ['setRemoteActor', [id, 'peer']]
    ]);
  } finally {
    client.dispose();
  }
});

it('opfs_client_delegates_streaming_hash_off_storage_worker', () => {
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  const client = new OpfsClient(() => worker);
  try {
    expect(client.handlesStreamingHash).toBe(false);
  } finally {
    client.dispose();
  }
});
