import { afterEach, it, expect, vi } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { encodeFrame } from './framing';
import { computeFastFingerprint } from './fingerprint';
import { HIGH_WATER, LOW_WATER, waitForLowWater } from './send';
import { BLOCK_BYTES } from './protocol-validation';
import type { TransferRecord } from '../storage/storage-types';
import {
  fixture,
  file,
  epoch,
  sessionId,
  actorA,
  actorB,
  cleanupTransfers
} from '../../../tests/unit/transfer-fixture';
afterEach(() => {
  cleanupTransfers();
  vi.clearAllTimers();
  vi.useRealTimers();
});
it('slow_receiver_stops_sender_at_credit_limit', async () => {
  const f = fixture();
  let release!: () => void;
  f.target.hold(new Promise<void>(r => (release = r)));
  await f.sender.offer(file(12 * 1048576));
  await vi.waitFor(() => expect(f.sender.metrics.maxOutstandingBytes).toBe(8 * 1048576), {
    timeout: 5000
  });
  expect(f.target.record!.checkpoint.durableOffset).toBe(0);
  expect(f.sender.metrics.outstandingBytes).toBeLessThanOrEqual(8 * 1048576);
  expect(f.sender.metrics.maxEngineBufferBytes).toBeLessThan(32 * 1048576);
  release();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'), { timeout: 5000 });
}, 15000);
it('high_water_waits_for_low_water_without_busy_poll', async () => {
  const f = fixture();
  f.a.autoDrain = false;
  await f.sender.offer(file(3 * 1048576));
  await vi.waitFor(() => expect(f.sender.metrics.bufferWaits).toBe(1));
  const sent = f.a.binaryCount;
  await Promise.resolve();
  expect(f.a.binaryCount).toBe(sent);
  f.a.autoDrain = true;
  f.a.drain();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
});
it('send_does_not_advance_durable_progress', async () => {
  const f = fixture();
  let release!: () => void;
  f.target.hold(new Promise<void>(r => (release = r)));
  await f.sender.offer(file(1048576));
  await vi.waitFor(() => expect(f.sender.progress?.bytesQueued).toBe(1048576));
  expect(f.sender.progress?.durableOffset).toBe(0);
  release();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
});
it('queueing_all_bytes_does_not_start_verification_before_durable_ack', async () => {
  const f = fixture();
  let release!: () => void;
  f.target.hold(new Promise<void>(r => (release = r)));
  await f.sender.offer(file(1048576));
  await vi.waitFor(() => expect(f.sender.progress?.bytesQueued).toBe(1048576));
  expect(f.sender.progress!.stage).toBe('transferring');
  release();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
});
it('corrupt_block_never_acknowledged', async () => {
  const f = fixture();
  f.a.corrupt = true;
  await f.sender.offer(file(1048576));
  await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('failed'));
  expect(f.target.record!.checkpoint.durableOffset).toBe(0);
  expect(f.b.controls.some(value => JSON.parse(value).type === 'CHECKPOINT_ACK')).toBe(false);
});
it('zero_byte_file_verifies_without_data_frames', async () => {
  const f = fixture();
  await f.sender.offer(file(0));
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  expect(f.a.binaryCount).toBe(0);
  expect(f.target.record!.checkpoint.durableOffset).toBe(0);
});
it('unauthorized_or_replayed_file_offer_is_rejected', async () => {
  const f = fixture();
  await f.sender.offer(file(0));
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  const offer = f.a.controls.find(value => JSON.parse(value).type === 'FILE_OFFER')!;
  f.a.send(offer);
  await vi.waitFor(() =>
    expect(f.b.controls.some(value => JSON.parse(value).code === 'PERMIT_REPLAY')).toBe(true)
  );
  expect(f.offers).toHaveLength(1);
});
it('permit_event_racing_file_offer_is_handled_with_bounded_wait', async () => {
  const f = fixture({ latePermit: true });
  await f.sender.offer(file(0));
  await Promise.resolve();
  expect(f.offers).toHaveLength(0);
  f.receiver.onPermit(f.permit);
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  expect(f.offers).toHaveLength(1);
});
it('missing_permit_times_out_in_ten_seconds_without_consent', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const f = fixture({ latePermit: true });
  await f.sender.offer(file(0));
  await vi.advanceTimersByTimeAsync(10000);
  expect(f.offers).toHaveLength(0);
  expect(f.b.controls.some(value => JSON.parse(value).code === 'PERMIT_MISSING')).toBe(true);
});
it('second_active_file_is_rejected', async () => {
  const f = fixture({ autoAccept: false });
  await f.sender.offer(file(1048576));
  await expect(f.sender.offer(file(1))).rejects.toThrow('TRANSFER_BUSY');
  expect(f.a.binaryCount).toBe(0);
});
it('closed_protocol_rejects_future_offer_before_hashing_or_authorization', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const f = fixture({ noProtocol: true });
  await vi.advanceTimersByTimeAsync(10000);
  const pending = f.sender.offer(file(0)).catch(error => (error as Error).message);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.authorizations).toBe(0);
  expect(await pending).toBe('CHANNEL_CLOSED');
});
it('wrong_session_sender_or_receiver_never_authorizes_consent', async () => {
  const f = fixture({ latePermit: true });
  await f.sender.offer(file(0));
  f.receiver.onPermit({ ...f.permit, sessionId: randomUUID() });
  f.receiver.onPermit({ ...f.permit, senderId: actorB });
  f.receiver.onPermit({ ...f.permit, receiverId: actorA });
  await Promise.resolve();
  expect(f.offers).toHaveLength(0);
  f.receiver.onPermit(f.permit);
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
});
it('progress_packet_cannot_increase_credit_or_checkpoint', async () => {
  const f = fixture();
  let release!: () => void;
  f.target.hold(new Promise<void>(r => (release = r)));
  await f.sender.offer(file(12 * 1048576));
  await vi.waitFor(() => expect(f.sender.metrics.maxOutstandingBytes).toBe(8 * 1048576), {
    timeout: 5000
  });
  f.b.send(
    JSON.stringify({
      type: 'TRANSFER_PROGRESS',
      epoch,
      transferId: f.permit.transferId,
      bytesReceived: 12 * 1048576,
      durableOffset: 12 * 1048576,
      totalBytes: 12 * 1048576,
      stage: 'verified'
    })
  );
  await Promise.resolve();
  await Promise.resolve();
  expect(f.sender.progress!.durableOffset).toBe(0);
  expect(f.sender.metrics.outstandingBytes).toBe(8 * 1048576);
  expect(f.sender.progress!.stage).toBe('transferring');
  release();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'), { timeout: 5000 });
}, 15000);
it('approved_current_file_can_pause_and_continue_without_new_authorization', async () => {
  const f = fixture();
  let release!: () => void;
  f.target.hold(new Promise<void>(r => (release = r)));
  await f.sender.offer(file(12 * 1048576));
  await vi.waitFor(() => expect(f.sender.metrics.maxOutstandingBytes).toBe(8 * 1048576), {
    timeout: 5000
  });
  f.sender.pause();
  expect(f.sender.progress!.stage).toBe('paused');
  release();
  f.sender.continueCurrent();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'), { timeout: 5000 });
  expect(f.authorizations).toBe(1);
}, 15000);
it('a_legacy_peer_never_receives_application_messages', async () => {
  const f = fixture({ noProtocol: true });
  const hello = JSON.parse(f.a.controls[0]!);
  f.a.dispatchEvent(
    new MessageEvent('message', { data: JSON.stringify({ ...hello, protocolVersion: 1 }) })
  );
  await vi.waitFor(() => expect(f.a.readyState).toBe('closed'));
  expect(f.a.controls.map(value => JSON.parse(value).type)).toEqual(['HELLO']);
  expect(f.authorizations).toBe(0);
});
it('v2_recovers_when_the_first_hello_was_sent_before_the_listener', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const f = fixture({ noProtocol: true });
  f.a.dropMessages = f.b.dropMessages = false;
  await vi.advanceTimersByTimeAsync(300);
  await Promise.all([f.sender.waitForProtocol(), f.receiver.waitForProtocol()]);
});

it('v2_accepts_an_offer_from_the_first_ready_peer_without_waiting_for_a_hello_retry', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const f = fixture({ noProtocol: true }),
    hello = JSON.parse(f.b.controls[0]!);
  f.a.dropMessages = f.b.dropMessages = false;
  f.a.dispatchEvent(new MessageEvent('message', { data: f.b.controls[0] }));
  await f.receiver.waitForProtocol();
  const message = {
    type: 'BATCH_OFFER' as const,
    epoch: hello.epoch,
    batchId: crypto.randomUUID(),
    permitId: crypto.randomUUID(),
    entries: [{ transferId: crypto.randomUUID(), name: 'file.bin', size: 1 }]
  };
  f.receiver.sendBatch(message);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.receivedBatch).toEqual([message]);
  expect(f.a.readyState).toBe('open');
});

it('sender_emits_file_end_with_exact_full_file_sha256', async () => {
  const f = fixture({ streamingOnly: true });
  const testFile = file(2 * 1048576);
  const expectedSha256 = createHash('sha256')
    .update(new Uint8Array(await testFile.arrayBuffer()))
    .digest('hex');
  await f.sender.offer(testFile);
  await vi.waitFor(() => expect(f.offers).toHaveLength(1));
  expect(f.offers[0]!.fullFileSha256).toBeUndefined();
  expect(f.offers[0]!.fastFingerprint).toBeDefined();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  const fileEnd = f.a.controls.map(c => JSON.parse(c)).find(c => c.type === 'FILE_END');
  expect(fileEnd).toBeDefined();
  expect(fileEnd.fullFileSha256).toBe(expectedSha256);
});

it('receiver_updates_hasher_and_verifies_with_computed_sha', async () => {
  const f = fixture({ streamingOnly: true });
  const testFile = file(2 * 1048576);
  const expectedSha256 = createHash('sha256')
    .update(new Uint8Array(await testFile.arrayBuffer()))
    .digest('hex');
  const verifySpy = vi.spyOn(f.target.api, 'verify');
  await f.sender.offer(testFile);
  await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('verified'));
  expect(verifySpy).toHaveBeenCalledWith(f.permit.transferId, expectedSha256, expectedSha256);
  const verified = f.b.controls.map(c => JSON.parse(c)).find(c => c.type === 'FILE_VERIFIED');
  expect(verified).toBeDefined();
});

it('receiver_fails_with_file_hash_mismatch_on_tampered_file_end', async () => {
  const f = fixture();
  const testFile = file(1048576);
  const originalSend = f.a.send.bind(f.a);
  f.a.send = (data: string | ArrayBuffer) => {
    if (typeof data === 'string') {
      const parsed = JSON.parse(data);
      if (parsed.type === 'FILE_END') {
        parsed.fullFileSha256 = '0'.repeat(64);
        originalSend(JSON.stringify(parsed));
        return;
      }
    }
    originalSend(data);
  };
  await f.sender.offer(testFile);
  await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('failed'));
  expect(f.receiver.progress?.stage).not.toBe('verified');
  const errorMessage = f.b.controls.map(c => JSON.parse(c)).find(c => c.type === 'ERROR');
  expect(errorMessage?.code).toBe('FILE_HASH_MISMATCH');
});

it('failed_manifest_preparation_does_not_close_channel_or_break_future_transfers', async () => {
  const f = fixture();
  const badFile = {
    name: 'bad.bin',
    size: 1048576,
    lastModified: Date.now(),
    type: 'application/octet-stream',
    arrayBuffer: async () => {
      throw new Error('FILE_READ_ERROR');
    },
    slice: () => {
      return {
        arrayBuffer: async () => {
          throw new Error('FILE_READ_ERROR');
        }
      } as unknown as Blob;
    }
  } as unknown as File;

  await expect(f.sender.offer(badFile)).rejects.toThrow();
  expect(f.a.readyState).toBe('open');
  expect(f.sender.progress?.stage).toBe('failed');

  await f.sender.offer(file(1024));
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
});

it('pipelines_multiple_blocks_on_receiver_even_while_first_commit_is_in_flight', async () => {
  const f = fixture();
  let release!: () => void;
  f.target.hold(new Promise<void>(r => (release = r)));
  await f.sender.offer(file(4 * 1048576));
  // Receiver decodes and counts received bytes for multiple blocks without blocking on block 0 commit
  await vi.waitFor(() => expect(f.receiver.progress?.bytesReceived).toBe(4 * 1048576));
  expect(f.receiver.progress?.durableOffset).toBe(0);
  release();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
});

it('negotiates_larger_frame_size_up_to_64kib_when_sctp_maxMessageSize_permits', async () => {
  const f = fixture({ maxMessageBytes: 262144 });
  await f.sender.waitForProtocol();
  expect(f.sender.protocolMessageLimit).toBe(65536);
  expect(f.receiver.protocolMessageLimit).toBe(65536);
  await f.sender.offer(file(128 * 1024));
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'));
  expect(f.a.binaryCount).toBe(3); // 128 KiB / (65536 - 64) = 2 full frames + 1 remainder frame
});

it('releases_pending_commit_memory_even_when_storage_detaches_buffer', async () => {
  const f = fixture();
  const commit = f.target.api.commitBlock.bind(f.target.api);
  f.target.api.commitBlock = async (id, index, bytes, expected) => {
    const copy = bytes.slice();
    // Simulate Worker postMessage detaching the caller's ArrayBuffer
    structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
    return commit(id, index, copy, expected);
  };
  await f.sender.offer(file(3 * 1048576));
  await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('verified'));
  expect(f.receiver.metrics.engineBufferBytes).toBe(0);
  expect(f.receiver.metrics.maxEngineBufferBytes).toBeLessThan(8 * 1048576);
});

it('sends_PING_keepalive_when_idle_and_replies_with_PONG', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const f = fixture();
  await vi.advanceTimersByTimeAsync(10);
  expect(f.a.controls.some(c => JSON.parse(c).type === 'PING')).toBe(false);
  await vi.advanceTimersByTimeAsync(15000);
  expect(f.a.controls.some(c => JSON.parse(c).type === 'PING')).toBe(true);
  expect(f.b.controls.some(c => JSON.parse(c).type === 'PONG')).toBe(true);
});

it('closes_unresponsive_datachannel_after_keepalive_timeout', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const f = fixture();
  await vi.advanceTimersByTimeAsync(10);
  f.b.dropMessages = true;
  await vi.advanceTimersByTimeAsync(45000);
  expect(f.a.readyState).toBe('closed');
});

it('does_not_close_datachannel_when_tab_freezes_past_keepalive_timeout', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const f = fixture();
  await vi.advanceTimersByTimeAsync(10);

  // Normal 15s keepalive tick
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.a.readyState).toBe('open');
  const pingsBeforeFreeze = f.a.controls.filter(c => JSON.parse(c).type === 'PING').length;

  // Simulate OS freezing the tab for 60s (Date.now jumps without timer ticks firing)
  f.b.dropMessages = true;
  vi.setSystemTime(Date.now() + 60_000);
  await vi.advanceTimersByTimeAsync(15_000);

  // Channel must stay open and send a fresh PING rather than closing
  expect(f.a.readyState).toBe('open');
  const pingsAfterWake = f.a.controls.filter(c => JSON.parse(c).type === 'PING').length;
  expect(pingsAfterWake).toBeGreaterThan(pingsBeforeFreeze);

  // If peer remains genuinely silent for 45s of steady ticks after wake, it closes
  await vi.advanceTimersByTimeAsync(45_000);
  expect(f.a.readyState).toBe('closed');
});

it('resets_keepalive_and_pings_on_visibilitychange_and_resume_events', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const listeners = new Map<string, Set<() => void>>();
  let visibilityState: DocumentVisibilityState = 'hidden';
  vi.stubGlobal('document', {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener: (type: string, fn: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn);
    }
  });

  try {
    const f = fixture();
    await vi.advanceTimersByTimeAsync(10);
    f.b.dropMessages = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.a.readyState).toBe('open');

    const pingsBefore = f.a.controls.filter(c => JSON.parse(c).type === 'PING').length;
    visibilityState = 'visible';
    for (const fn of listeners.get('visibilitychange') ?? []) fn();
    expect(f.a.controls.filter(c => JSON.parse(c).type === 'PING').length).toBe(pingsBefore + 1);

    // Because lastInboundAt was reset, advancing 30s does not close yet
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.a.readyState).toBe('open');

    for (const fn of listeners.get('resume') ?? []) fn();
    expect(f.a.controls.filter(c => JSON.parse(c).type === 'PING').length).toBe(pingsBefore + 4);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('closes_silently_unresponsive_datachannel_when_tab_is_hidden_with_60s_throttled_ticks', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const listeners = new Map<string, Set<() => void>>();
  vi.stubGlobal('document', {
    visibilityState: 'hidden' as DocumentVisibilityState,
    addEventListener: (type: string, fn: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn);
    }
  });

  try {
    const f = fixture();
    await vi.advanceTimersByTimeAsync(10);
    f.b.dropMessages = true;

    // Simulate Chrome throttling background interval ticks to 60s while tab is hidden.
    vi.setSystemTime(Date.now() + 60_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.a.readyState).toBe('open');
    expect(f.a.controls.some(c => JSON.parse(c).type === 'PING')).toBe(true);

    // Another 60s of genuine silence while hidden must close the channel.
    vi.setSystemTime(Date.now() + 60_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.a.readyState).toBe('closed');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('does_not_close_datachannel_when_hidden_tab_wakes_from_os_suspend_before_visibilitychange', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const listeners = new Map<string, Set<() => void>>();
  vi.stubGlobal('document', {
    visibilityState: 'hidden' as DocumentVisibilityState,
    addEventListener: (type: string, fn: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn);
    }
  });

  try {
    const f = fixture();
    await vi.advanceTimersByTimeAsync(10);
    const pingsBeforeSuspend = f.a.controls.filter(c => JSON.parse(c).type === 'PING').length;

    // OS suspends the hidden page for ~10 minutes; the first late tick runs while still hidden
    // (Safari/iOS fire no `resume` event and dispatch visibilitychange as a later task).
    f.b.dropMessages = true;
    vi.setSystemTime(Date.now() + 600_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.a.readyState).toBe('open');
    expect(f.a.controls.filter(c => JSON.parse(c).type === 'PING').length).toBeGreaterThan(
      pingsBeforeSuspend
    );

    // Afterwards the peer stays genuinely silent with throttled 60s hidden ticks: it must close.
    vi.setSystemTime(Date.now() + 45_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.a.readyState).toBe('open');
    vi.setSystemTime(Date.now() + 45_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.a.readyState).toBe('closed');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('removes_visibility_and_resume_listeners_when_keepalive_stops', async () => {
  const listeners = new Map<string, Set<() => void>>();
  vi.stubGlobal('document', {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (type: string, fn: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn);
    }
  });

  try {
    const { KeepaliveMonitor } = await import('./keepalive');
    const monitor = new KeepaliveMonitor({
      channel: {
        readyState: 'open',
        bufferedAmount: 0,
        close: vi.fn()
      } as unknown as RTCDataChannel,
      isDisposed: () => false,
      sendPing: vi.fn()
    });

    monitor.start();
    expect(listeners.get('visibilitychange')?.size).toBe(1);
    expect(listeners.get('resume')?.size).toBe(1);

    monitor.stop();
    expect(listeners.get('visibilitychange')?.size).toBe(0);
    expect(listeners.get('resume')?.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('invokes_onKeepaliveTimeout_instead_of_closing_channel_when_provided', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const { createTransferController } = await import('./transfer-controller');
  const { Channel } = await import('../../../tests/unit/transfer-fixture');
  const a = new Channel();
  const b = new Channel();
  a.peer = b;
  b.peer = a;

  const onTimeout = vi.fn();
  const dummyStorage = {
    create: vi.fn(),
    commitBlock: vi.fn(),
    verify: vi.fn(),
    get: vi.fn(),
    setStage: vi.fn(),
    setRemoteActor: vi.fn(),
    markSaved: vi.fn(),
    list: vi.fn(async () => []),
    getFile: vi.fn(),
    recover: vi.fn(),
    close: vi.fn(),
    discard: vi.fn()
  };

  const ctrlA = createTransferController({
    channel: a as unknown as RTCDataChannel,
    epoch,
    storage: dummyStorage,
    authorization: { sessionId: randomUUID(), localActorId: actorA, remoteActorId: actorB },
    authorizeOffer: vi.fn(),
    onOffer: vi.fn(),
    onProgress: vi.fn(),
    onKeepaliveTimeout: onTimeout
  });
  const ctrlB = createTransferController({
    channel: b as unknown as RTCDataChannel,
    epoch,
    storage: dummyStorage,
    authorization: { sessionId: randomUUID(), localActorId: actorB, remoteActorId: actorA },
    authorizeOffer: vi.fn(),
    onOffer: vi.fn(),
    onProgress: vi.fn()
  });

  try {
    await vi.advanceTimersByTimeAsync(10);
    b.dropMessages = true;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(onTimeout).toHaveBeenCalledOnce();
    expect(a.readyState).toBe('open');

    await vi.advanceTimersByTimeAsync(45_000);
    expect(onTimeout).toHaveBeenCalledTimes(2);
    expect(a.readyState).toBe('open');
  } finally {
    ctrlA.dispose();
    ctrlB.dispose();
  }
});

it('probeLiveness_returns_true_on_PONG_and_false_on_timeout', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  });
  const f = fixture();
  await vi.advanceTimersByTimeAsync(10);

  const live = await f.sender.probeLiveness?.(1500);
  expect(live).toBe(true);

  f.b.dropMessages = true;
  const deadPromise = f.sender.probeLiveness?.(1500);
  await vi.advanceTimersByTimeAsync(1500);
  expect(await deadPromise).toBe(false);
});

it('processes_binary_frames_synchronously_when_chain_idle_while_preserving_fifo_behind_pending_control', async () => {
  const f = fixture();
  await f.receiver.waitForProtocol();

  const transferId = randomUUID();
  const permitId = randomUUID();
  const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const sha256 = createHash('sha256').update(payload).digest('hex');

  f.receiver.onPermit({
    permitId,
    sessionId: '750e8400-e29b-41d4-a716-446655440002',
    senderId: actorA,
    receiverId: actorB,
    transferId,
    expiresAt: new Date(Date.now() + 10_000).toISOString()
  });

  f.b.dispatchEvent(
    new MessageEvent('message', {
      data: JSON.stringify({
        type: 'FILE_OFFER',
        epoch,
        permitId,
        manifest: {
          protocolVersion: 2,
          transferId,
          size: 8,
          fastFingerprint: '0'.repeat(64),
          integrityBlockSize: 1048576,
          name: 'fast.bin',
          mimeType: 'application/octet-stream',
          lastModified: 1
        }
      })
    })
  );

  await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('transferring'));
  // Let FILE_OFFER / accept chain settle
  await new Promise(resolve => setTimeout(resolve, 10));

  // Dispatch BLOCK_BEGIN and immediately in the same tick dispatch frame1:
  // frame1 MUST wait behind BLOCK_BEGIN in FIFO order (not throw DATA_BEFORE_CONSENT).
  f.b.dispatchEvent(
    new MessageEvent('message', {
      data: JSON.stringify({
        type: 'BLOCK_BEGIN',
        epoch,
        transferId,
        index: 0,
        offset: 0,
        length: 8,
        sha256
      })
    })
  );
  f.b.dispatchEvent(
    new MessageEvent('message', {
      data: encodeFrame(
        { transferId, epoch, blockIndex: 0, offset: 0, payload: payload.subarray(0, 4) },
        65536
      )
    })
  );

  await vi.waitFor(() => expect(f.receiver.progress?.bytesReceived).toBe(4));
  expect(f.receiver.progress?.stage).toBe('transferring');
  // Flush remaining microtask from the queued chain's .finally() so chainDepth settles to 0
  await Promise.resolve();

  // Chain is now idle: dispatching frame2 MUST update bytesReceived synchronously without awaiting microtasks.
  f.b.dispatchEvent(
    new MessageEvent('message', {
      data: encodeFrame(
        { transferId, epoch, blockIndex: 0, offset: 4, payload: payload.subarray(4, 8) },
        65536
      )
    })
  );
  expect(f.receiver.progress?.bytesReceived).toBe(8);
});

it('low_water_threshold_resumes_at_high_fill_ratio', async () => {
  const f = fixture();
  const ac = new AbortController();
  expect(HIGH_WATER).toBe(2097152);
  expect(LOW_WATER).toBe(1572864);

  f.a.bufferedAmount = HIGH_WATER + 65536;
  const waiting = waitForLowWater(f.a as unknown as RTCDataChannel, ac.signal);
  expect(f.a.bufferedAmountLowThreshold).toBe(1572864);

  // Simulate partial SCTP drain down to 1.5 MiB (still above old 512 KiB threshold)
  f.a.bufferedAmount = 1572864;
  f.a.dispatchEvent(new Event('bufferedamountlow'));
  await expect(waiting).resolves.toBeUndefined();
});

it('sender_prefetches_up_to_3_blocks_while_channel_stalls_within_credit_and_bounds_memory', async () => {
  const f = fixture();
  const srcFile = file(6 * BLOCK_BYTES);
  const readOffsets: number[] = [];
  const origSlice = srcFile.slice.bind(srcFile);
  srcFile.slice = ((start?: number, end?: number, contentType?: string) => {
    if (typeof start === 'number' && typeof end === 'number') {
      readOffsets.push(start);
    }
    return origSlice(start, end, contentType);
  }) as typeof srcFile.slice;

  // Reset offsets and park bufferedAmount at HIGH_WATER right when FILE_OFFER arrives on receiver
  const origPeerDispatch = f.b.dispatchEvent.bind(f.b);
  f.b.dispatchEvent = (event: Event) => {
    if (event instanceof MessageEvent && typeof event.data === 'string') {
      const msg = JSON.parse(event.data);
      if (msg.type === 'FILE_OFFER') {
        readOffsets.length = 0;
        f.a.autoDrain = false;
        f.a.bufferedAmount = HIGH_WATER;
      }
    }
    return origPeerDispatch(event);
  };

  await f.sender.offer(srcFile);
  await vi.waitFor(() => expect(f.sender.metrics.bufferWaits).toBe(1), { timeout: 5000 });
  // Wait briefly for in-flight prefetch reads + digests to settle
  await vi.waitFor(() => expect(readOffsets).toHaveLength(4), { timeout: 2000 });

  expect(readOffsets).toEqual([0, BLOCK_BYTES, 2 * BLOCK_BYTES, 3 * BLOCK_BYTES]);
  expect(f.sender.metrics.maxEngineBufferBytes).toBeLessThan(32 * BLOCK_BYTES);

  f.a.autoDrain = true;
  f.a.drain();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'), { timeout: 5000 });
  expect(f.sender.metrics.maxEngineBufferBytes).toBeLessThan(32 * BLOCK_BYTES);
}, 15_000);

it('sender_prefetch_does_not_read_past_credit_window_when_receiver_holds_commits', async () => {
  const f = fixture();
  let release!: () => void;
  f.target.hold(new Promise<void>(r => (release = r)));
  const srcFile = file(12 * BLOCK_BYTES);
  const readOffsets: number[] = [];
  const origSlice = srcFile.slice.bind(srcFile);
  srcFile.slice = ((start?: number, end?: number, contentType?: string) => {
    if (typeof start === 'number' && typeof end === 'number') {
      readOffsets.push(start);
    }
    return origSlice(start, end, contentType);
  }) as typeof srcFile.slice;

  const origPeerDispatch = f.b.dispatchEvent.bind(f.b);
  f.b.dispatchEvent = (event: Event) => {
    if (event instanceof MessageEvent && typeof event.data === 'string') {
      const msg = JSON.parse(event.data);
      if (msg.type === 'FILE_OFFER') {
        readOffsets.length = 0;
      }
    }
    return origPeerDispatch(event);
  };

  await f.sender.offer(srcFile);
  await vi.waitFor(() => expect(f.sender.metrics.outstandingBytes).toBe(8 * BLOCK_BYTES), {
    timeout: 5000
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(Math.max(...readOffsets)).toBeLessThan(8 * BLOCK_BYTES);

  release();
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('verified'), { timeout: 5000 });
}, 15000);

it('propagates_SOURCE_TRUNCATED_from_prefetched_block_and_resets_engine_buffer', async () => {
  const f = fixture();
  const baseFile = file(4 * BLOCK_BYTES);
  const origSlice = baseFile.slice.bind(baseFile);
  let offerSeen = false;
  const origPeerDispatch = f.b.dispatchEvent.bind(f.b);
  f.b.dispatchEvent = (event: Event) => {
    if (event instanceof MessageEvent && typeof event.data === 'string') {
      if (JSON.parse(event.data).type === 'FILE_OFFER') offerSeen = true;
    }
    return origPeerDispatch(event);
  };
  baseFile.slice = ((start?: number, end?: number, contentType?: string) => {
    const sliced = origSlice(start, end, contentType);
    if (offerSeen && start === BLOCK_BYTES) {
      return new Blob([new Uint8Array(10)]);
    }
    return sliced;
  }) as typeof baseFile.slice;

  await f.sender.offer(baseFile);
  await vi.waitFor(() => expect(f.sender.progress?.stage).toBe('failed'), { timeout: 5000 });
  expect(f.sender.metrics.engineBufferBytes).toBe(0);
});

function createStalledPrefetchFixture(stallOffset: number, stallChannel = false) {
  const f = fixture();
  const srcFile = file(5 * BLOCK_BYTES);
  const origSlice = srcFile.slice.bind(srcFile);
  let releasePendingRead!: () => void;
  let held = false;
  let offerSent = false;
  const origPeerDispatch = f.b.dispatchEvent.bind(f.b);
  f.b.dispatchEvent = (event: Event) => {
    if (event instanceof MessageEvent && typeof event.data === 'string') {
      if (JSON.parse(event.data).type === 'FILE_OFFER') {
        offerSent = true;
        if (stallChannel) {
          f.a.autoDrain = false;
          f.a.bufferedAmount = HIGH_WATER;
        }
      }
    }
    return origPeerDispatch(event);
  };
  srcFile.slice = ((start?: number, end?: number, contentType?: string) => {
    const blob = origSlice(start, end, contentType);
    if (offerSent && !held && start === stallOffset) {
      held = true;
      const gated = blob.arrayBuffer.bind(blob);
      blob.arrayBuffer = () =>
        new Promise<ArrayBuffer>(resolve => {
          releasePendingRead = () => void gated().then(resolve);
        });
    }
    return blob;
  }) as typeof srcFile.slice;
  return {
    f,
    srcFile,
    getRelease: () => releasePendingRead
  };
}

it('resets_send_read_buffer_when_replaced_with_pending_prefetch_and_handles_pause_continue', async () => {
  const { f, srcFile, getRelease } = createStalledPrefetchFixture(2 * BLOCK_BYTES, true);

  await f.sender.offer(srcFile);
  await vi.waitFor(() => expect(f.sender.metrics.bufferWaits).toBe(1), { timeout: 5000 });
  await vi.waitFor(() => expect(getRelease()).toBeTypeOf('function'), { timeout: 2000 });
  expect(f.sender.metrics.engineBufferBytes).toBeGreaterThan(0);

  // Pause and continue works cleanly before aborting/replacing
  f.sender.pause();
  expect(f.sender.progress?.stage).toBe('paused');
  f.sender.continueCurrent();
  expect(f.sender.progress?.stage).toBe('transferring');

  // Inject FILE_REJECT and synchronously replace ctx.active with a new FILE_OFFER before runSendLoop's finally settles
  const offer = JSON.parse(f.a.controls.find(c => JSON.parse(c).type === 'FILE_OFFER')!);
  f.a.dispatchEvent(
    new MessageEvent('message', {
      data: JSON.stringify({
        type: 'FILE_REJECT',
        epoch,
        transferId: offer.manifest.transferId,
        code: 'USER_REJECTED'
      })
    })
  );

  const replacementId = randomUUID();
  const replacementPermit = {
    permitId: randomUUID(),
    sessionId,
    senderId: actorB,
    receiverId: actorA,
    transferId: replacementId,
    expiresAt: new Date(Date.now() + 10000).toISOString()
  };
  f.sender.onPermit(replacementPermit);
  f.a.dispatchEvent(
    new MessageEvent('message', {
      data: JSON.stringify({
        type: 'FILE_OFFER',
        epoch,
        permitId: replacementPermit.permitId,
        manifest: {
          protocolVersion: 2,
          transferId: replacementId,
          size: 0,
          fastFingerprint: '0'.repeat(64),
          integrityBlockSize: BLOCK_BYTES,
          name: 'replacement.bin',
          mimeType: 'application/octet-stream',
          lastModified: 1
        }
      })
    })
  );
  await vi.waitFor(() => expect(f.sender.currentFile?.transferId).toBe(replacementId));
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(f.sender.metrics.engineBufferBytes).toBe(0);

  getRelease()();
  await Promise.resolve();
  await Promise.resolve();
  expect(f.sender.metrics.engineBufferBytes).toBe(0);
});

it('cancelling_sender_with_hanging_prefetch_read_resets_engine_buffer_immediately', async () => {
  const { f, srcFile, getRelease } = createStalledPrefetchFixture(BLOCK_BYTES, false);

  await f.sender.offer(srcFile);
  await vi.waitFor(() => expect(getRelease()).toBeTypeOf('function'), { timeout: 2000 });
  await vi.waitFor(() => expect(f.sender.metrics.engineBufferBytes).toBeGreaterThan(0));

  await f.sender.cancel(false);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(f.sender.metrics.engineBufferBytes).toBe(0);
});

it('uses_background_hash_worker_for_accepted_nonempty_receive_and_skips_worker_on_zero_byte_or_reject', async () => {
  let constructed = 0;
  let terminated = 0;
  const instances: FakeHashWorker[] = [];
  class FakeHashWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    private hash = createHash('sha256');
    private alive = true;
    receivedTransferCount = 0;
    constructor(_url: URL, _opts?: WorkerOptions) {
      constructed++;
      instances.push(this);
    }
    postMessage(data: { op?: string; buffer?: ArrayBuffer }, transfer?: Transferable[]) {
      if (!this.alive) return;
      if (data.op === 'init') {
        this.hash = createHash('sha256');
        return;
      }
      if (data.op === 'chunk') {
        expect(data.buffer).toBeInstanceOf(ArrayBuffer);
        expect(transfer).toContain(data.buffer);
        this.receivedTransferCount++;
        const byteLength = data.buffer!.byteLength;
        this.hash.update(new Uint8Array(data.buffer!));
        queueMicrotask(() => {
          if (this.alive) {
            this.onmessage?.({
              data: { kind: 'chunk-ack', bytes: byteLength }
            } as MessageEvent);
          }
        });
        return;
      }
      if (data.op === 'digest') {
        const digest = this.hash.digest('hex');
        queueMicrotask(() => {
          if (this.alive)
            this.onmessage?.({ data: { kind: 'hash', hash: digest } } as MessageEvent);
        });
      }
    }
    terminate() {
      if (!this.alive) return;
      this.alive = false;
      terminated++;
    }
  }

  vi.stubGlobal('Worker', FakeHashWorker);
  try {
    // 1) Zero-byte transfer skips hash workers on both sender & receiver
    const zeroFx = fixture({ streamingOnly: true });
    await zeroFx.sender.offer(file(0));
    await vi.waitFor(() => expect(zeroFx.receiver.progress?.stage).toBe('verified'));
    await vi.waitFor(() => expect(zeroFx.sender.progress?.stage).toBe('verified'));
    expect(constructed).toBe(0);
    expect(terminated).toBe(0);
    expect(zeroFx.target.record?.manifest.fullFileSha256).toBe(createHash('sha256').digest('hex'));

    // 2) Rejected incoming offer spawns zero hash workers
    const rejectFx = fixture({ autoAccept: false, streamingOnly: true });
    const src2 = file(2 * BLOCK_BYTES);
    await rejectFx.sender.offer(src2);
    await vi.waitFor(() => expect(rejectFx.receiver.progress?.stage).toBe('awaiting-consent'));
    expect(constructed).toBe(0);
    rejectFx.receiver.reject(rejectFx.receiver.currentFile!.transferId);
    await vi.waitFor(() => expect(rejectFx.sender.progress?.stage).toBe('cancelled'));
    expect(constructed).toBe(0);

    // 3) Accepted non-empty transfer delegates both sender & receiver hashing to Worker threads
    const okFx = fixture({ streamingOnly: true });
    const src3 = file(2 * BLOCK_BYTES);
    const expectedSha3 = createHash('sha256')
      .update(new Uint8Array(await src3.arrayBuffer()))
      .digest('hex');
    await okFx.sender.offer(src3);
    await vi.waitFor(() => expect(okFx.receiver.progress?.stage).toBe('verified'));
    await vi.waitFor(() => expect(okFx.sender.progress?.stage).toBe('verified'));
    expect(constructed).toBe(2);
    expect(terminated).toBe(2);
    expect(instances[0]!.receivedTransferCount).toBe(2);
    expect(instances[1]!.receivedTransferCount).toBe(2);
    expect(okFx.target.record?.manifest.fullFileSha256).toBe(expectedSha3);

    // 4) Cancelling mid-transfer terminates active sender & receiver hash workers cleanly
    const cancelFx = fixture({ streamingOnly: true });
    let releaseHold!: () => void;
    cancelFx.target.hold(new Promise<void>(r => (releaseHold = r)));
    await cancelFx.sender.offer(file(2 * BLOCK_BYTES));
    await vi.waitFor(() => expect(cancelFx.receiver.progress?.stage).toBe('transferring'));
    await vi.waitFor(() => expect(constructed).toBe(4));
    await cancelFx.receiver.cancel(false);
    releaseHold();
    await vi.waitFor(() => expect(terminated).toBe(4));
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps_paused_stage_without_overwriting_failed_or_verified_when_channel_closes_during_file_end', async () => {
  const f1 = fixture({ streamingOnly: true });
  let holdClose!: () => void;
  const origClose = f1.target.api.close.bind(f1.target.api);
  f1.target.api.close = async id => {
    await new Promise<void>(r => (holdClose = r));
    return origClose(id);
  };
  await f1.sender.offer(file(BLOCK_BYTES));
  await vi.waitFor(() => expect(holdClose).toBeTypeOf('function'));
  f1.b.close();
  holdClose();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(f1.receiver.progress?.stage).toBe('paused');
  expect(f1.b.controls.some(c => JSON.parse(c).type === 'FILE_VERIFIED')).toBe(false);

  const f2 = fixture({ streamingOnly: true });
  let releaseCommit!: () => void;
  f2.target.hold(new Promise<void>(r => (releaseCommit = r)));
  await f2.sender.offer(file(BLOCK_BYTES));
  // Close channel while final commit or verify is pending
  await vi.waitFor(() =>
    expect(f2.a.controls.some(c => JSON.parse(c).type === 'FILE_END')).toBe(true)
  );
  f2.b.close();
  releaseCommit();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(f2.receiver.progress?.stage).toBe('paused');
});

it('fails_transfer_with_hash_worker_error_code_when_worker_crashes_mid_stream', async () => {
  const workers: Array<{ onerror: (() => void) | null; terminate: ReturnType<typeof vi.fn> }> = [];
  class CrashingHashWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    terminate = vi.fn();
    private chunkCount = 0;
    private readonly crashOnFirstChunk: boolean;
    constructor() {
      this.crashOnFirstChunk = workers.length === 0;
      workers.push(this);
    }
    postMessage(data: { op?: string; buffer?: ArrayBuffer }) {
      if (data.op === 'chunk') {
        this.chunkCount++;
        if (this.crashOnFirstChunk && this.chunkCount === 1) {
          queueMicrotask(() => this.onerror?.());
        } else {
          queueMicrotask(() =>
            this.onmessage?.({
              data: { kind: 'chunk-ack', bytes: data.buffer?.byteLength ?? 0 }
            } as MessageEvent)
          );
        }
      }
    }
  }
  vi.stubGlobal('Worker', CrashingHashWorker);
  try {
    const f = fixture({ streamingOnly: true });
    await f.sender.offer(file(2 * BLOCK_BYTES));
    await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('failed'));
    expect(
      f.b.controls.some(c => {
        const msg = JSON.parse(c);
        return msg.type === 'ERROR' && msg.code === 'HASH_WORKER_FAILED';
      })
    ).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('bounds_hash_worker_backlog_and_tracks_hash_buffer_memory_until_chunk_ack', async () => {
  const workers: Array<{
    onmessage: ((event: MessageEvent) => void) | null;
    terminate: ReturnType<typeof vi.fn>;
    pendingAcks: number[];
    hash: ReturnType<typeof createHash>;
  }> = [];
  class StallingHashWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    terminate = vi.fn();
    pendingAcks: number[] = [];
    hash = createHash('sha256');
    constructor() {
      workers.push(this);
    }
    postMessage(data: { op?: string; buffer?: ArrayBuffer }) {
      if (data.op === 'init') this.hash = createHash('sha256');
      if (data.op === 'chunk' && data.buffer) {
        this.hash.update(new Uint8Array(data.buffer));
        this.pendingAcks.push(data.buffer.byteLength);
      }
      if (data.op === 'digest') {
        const digest = this.hash.digest('hex');
        queueMicrotask(() =>
          this.onmessage?.({ data: { kind: 'hash', hash: digest } } as MessageEvent)
        );
      }
    }
  }
  vi.stubGlobal('Worker', StallingHashWorker);
  try {
    const f = fixture({ streamingOnly: true });
    await f.sender.offer(file(4 * BLOCK_BYTES));
    await vi.waitFor(() => expect(workers.length).toBeGreaterThanOrEqual(1));
    await vi.waitFor(() => expect(workers[0]!.pendingAcks.length).toBe(2));
    await new Promise(resolve => setTimeout(resolve, 25));
    // Must stay bounded at 2 MiB until chunk-ack drains capacity
    expect(workers[0]!.pendingAcks.length).toBe(2);
    expect(f.sender.metrics.engineBufferBytes).toBeGreaterThanOrEqual(2 * BLOCK_BYTES);

    while (f.sender.progress?.stage !== 'verified') {
      for (const w of workers) {
        while (w.pendingAcks.length > 0) {
          const bytes = w.pendingAcks.shift()!;
          w.onmessage?.({ data: { kind: 'chunk-ack', bytes } } as MessageEvent);
        }
      }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('verified'));
    expect(f.sender.metrics.engineBufferBytes).toBe(0);
    expect(f.receiver.metrics.engineBufferBytes).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('skips_sender_receiver_and_resume_hash_workers_when_redundant_or_resuming', async () => {
  let constructed = 0;
  let streamingInits = 0;
  let hashFileCalls = 0;
  class CountingHashWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    terminate = vi.fn();
    constructor() {
      constructed++;
    }
    postMessage(data: { op?: string; file?: Blob }) {
      if (data.op === 'init') streamingInits++;
      if (data.op === 'hashFile' && data.file) {
        hashFileCalls++;
        void data.file.arrayBuffer().then(buf => {
          const hash = createHash('sha256').update(new Uint8Array(buf)).digest('hex');
          this.onmessage?.({ data: { kind: 'hash', hash } } as MessageEvent);
        });
      }
    }
  }
  vi.stubGlobal('Worker', CountingHashWorker);
  try {
    // 1) Precomputed manifest SHA + handlesStreamingHash storage spawns zero hash workers
    const precomputed = fixture();
    Object.defineProperty(precomputed.target.api, 'handlesStreamingHash', { value: true });
    await precomputed.sender.offer(file(2 * BLOCK_BYTES));
    await vi.waitFor(() => expect(precomputed.receiver.progress?.stage).toBe('verified'));
    await vi.waitFor(() => expect(precomputed.sender.progress?.stage).toBe('verified'));
    expect(constructed).toBe(0);

    // 2) Resumed transfer spawns zero receiver hash workers and falls back to OPFS verify
    const resumeFx = fixture({ streamingOnly: true });
    const raw = new Uint8Array(2 * BLOCK_BYTES).fill(7);
    const resumeFile = new File([raw], 'resume.bin', { lastModified: 1 });
    const fp = await computeFastFingerprint(
      resumeFile,
      resumeFile.name,
      resumeFile.size,
      resumeFile.lastModified
    );
    const resumeId = randomUUID();
    const record: TransferRecord = {
      schemaVersion: 1,
      manifest: {
        protocolVersion: 2,
        transferId: resumeId,
        size: raw.length,
        fastFingerprint: fp,
        integrityBlockSize: BLOCK_BYTES,
        name: resumeFile.name,
        mimeType: '',
        lastModified: 1
      },
      checkpoint: { durableOffset: BLOCK_BYTES, nextBlockIndex: 1 },
      stage: 'paused',
      updatedAt: 1,
      locator: resumeId
    };
    const verifySpy = vi.spyOn(resumeFx.target.api, 'verify');
    resumeFx.target.seed(record, raw.slice(0, BLOCK_BYTES));
    await resumeFx.receiver.requestResume(record);
    await vi.waitFor(() => expect(resumeFx.resumeOffers).toHaveLength(1));
    await resumeFx.sender.resume(resumeFile, resumeFx.resumeOffers[0]!);
    await vi.waitFor(() => expect(resumeFx.receiver.progress?.stage).toBe('verified'));
    await vi.waitFor(() => expect(resumeFx.sender.progress?.stage).toBe('verified'));
    expect(streamingInits).toBe(0);
    expect(hashFileCalls).toBe(1);
    expect(verifySpy).toHaveBeenCalledExactlyOnceWith(
      resumeId,
      createHash('sha256').update(raw).digest('hex'),
      undefined
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
/** Commits block 0 normally and never settles later blocks, so the receive stays mid-transfer. */
function stallAfterFirstBlock(f: ReturnType<typeof fixture>) {
  const commitBlock = f.target.api.commitBlock;
  f.target.api.commitBlock = (id, index, bytes, sha) =>
    index >= 1 ? new Promise(() => {}) : commitBlock(id, index, bytes, sha);
}
it('disposing_the_receiver_mid_transfer_persists_paused_without_cancel_or_error', async () => {
  const f = fixture();
  stallAfterFirstBlock(f);
  await f.sender.offer(file(4 * 1048576));
  await vi.waitFor(() => expect(f.receiver.progress?.durableOffset).toBe(1048576));
  expect(f.target.record?.stage).toBe('transferring');
  f.receiver.dispose();
  await vi.waitFor(() => expect(f.target.record?.stage).toBe('paused'));
  expect(f.b.controls.some(c => c.includes('"CANCEL"') || c.includes('"ERROR"'))).toBe(false);
});
it('disposing_the_receiver_after_an_explicit_cancel_keeps_the_record_cancelled', async () => {
  const f = fixture();
  stallAfterFirstBlock(f);
  await f.sender.offer(file(4 * 1048576));
  await vi.waitFor(() => expect(f.receiver.progress?.durableOffset).toBe(1048576));
  const cancelled = f.receiver.cancel(true);
  f.receiver.dispose();
  await cancelled;
  await vi.waitFor(() => expect(f.target.record?.stage).toBe('cancelled'));
  expect(f.b.controls.some(c => c.includes('"CANCEL"') && c.includes('"keepPartial":true'))).toBe(
    true
  );
});
