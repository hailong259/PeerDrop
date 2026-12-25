import { createFrameCodec } from './framing';
import { prepareManifest } from './manifest';
import type { ControlMessage } from './protocol-types';
import { BLOCK_BYTES, isUuid } from './protocol-validation';
import { digestBlock, waitForChange, waitForLowWater, watermarksForRoute } from './send';
import { createBackgroundStreamingHasher } from './streaming-hasher';
import { elapsedMs, markTransferStarted } from './transfer-metrics';
import { RELAY_MAX_BYTES, type Active, type TransferContext } from './transfer-types';

export async function offerFile(
  ctx: TransferContext,
  file: File,
  transferId: string,
  validPermit: (
    permit: Awaited<ReturnType<TransferContext['deps']['authorizeOffer']>>,
    id: string
  ) => boolean
): Promise<void> {
  if (ctx.disposed || ctx.lifetime.signal.aborted || ctx.deps.channel.readyState !== 'open')
    throw new Error('CHANNEL_CLOSED');
  if (ctx.busy()) throw new Error('TRANSFER_BUSY');
  if (ctx.deps.getRoute?.() === 'TURN' && file.size > RELAY_MAX_BYTES)
    throw new Error('RELAY_LIMIT_EXCEEDED');
  ctx.ensureAuthority();
  if (!isUuid(transferId)) throw new Error('TRANSFER_ID_INVALID');

  const a = ctx.newActive(transferId, 'send');
  a.file = file;
  ctx.publish();

  try {
    const prepared = await (ctx.deps.prepare
      ? ctx.deps.prepare(file, a.abort.signal, () => {})
      : prepareManifest(
          file,
          a.abort.signal,
          () => {},
          bytes => {
            ctx.metrics.maxHashBufferBytes = Math.max(ctx.metrics.maxHashBufferBytes, bytes);
            ctx.setMemory('hash-read', bytes);
          }
        ));
    ctx.current(a);
    a.manifest = { ...prepared, transferId: a.id };
    ctx.ensureAuthority();
    const batchPermitId = ctx.deps.batchPermitIdFor?.(a.id);
    let permitId: string;
    if (batchPermitId && isUuid(batchPermitId)) {
      permitId = batchPermitId;
    } else {
      const permit = await ctx.deps.authorizeOffer(a.id);
      ctx.current(a);
      if (!validPermit(permit, a.id)) throw new Error('PERMIT_INVALID');
      permitId = permit.permitId;
    }
    await ctx.waitForProtocol(a.abort.signal);
    ctx.current(a);
    a.stage = 'awaiting-consent';
    ctx.publish();
    ctx.control({
      type: 'FILE_OFFER',
      epoch: ctx.deps.epoch,
      manifest: a.manifest,
      permitId
    });
  } catch (error) {
    if (!a.abort.signal.aborted) {
      a.stage = 'failed';
      a.senderHasher?.destroy();
      a.senderHasher = undefined;
      a.abort.abort();
      ctx.publish();
    }
    throw error;
  }
}

export function handleFileAccept(
  ctx: TransferContext,
  a: Active,
  message: Extract<ControlMessage, { type: 'FILE_ACCEPT' }>
) {
  if (a.mode !== 'send' || a.accepted || message.durableOffset !== (a.resuming ? a.durable : 0))
    throw new Error('CONSENT_INVALID');
  a.accepted = true;
  a.credit = message.creditBytes;
  a.stage = 'transferring';
  markTransferStarted(ctx.metrics, a);
  ctx.publish();
  void runSendLoop(ctx, a).catch(error => {
    if (!a.abort.signal.aborted) ctx.fail(ctx.code(error));
  });
}

const MAX_PREFETCH_BLOCKS = 3;

function readSliceWithAbort(blob: Blob, signal: AbortSignal): Promise<ArrayBuffer> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    blob.arrayBuffer().then(
      buf => {
        signal.removeEventListener('abort', onAbort);
        resolve(buf);
      },
      err => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export async function runSendLoop(ctx: TransferContext, a: Active) {
  const manifest = a.manifest!;
  const file = a.file!;
  const codec = createFrameCodec({
    transferId: a.id,
    epoch: ctx.deps.epoch,
    fileSize: manifest.size,
    maxMessageBytes: ctx.maxMessage
  });
  const ceiling = codec.ceiling;
  if (a.durable === 0 && manifest.size > 0 && !manifest.fullFileSha256) {
    a.senderHasher = createBackgroundStreamingHasher(bytes => {
      if (ctx.active === a) ctx.setMemory('send-hash', bytes);
    });
  }

  // Prefetched blocks overlap, so these add up work time rather than wall-clock time.
  const prepareBlock = async (offset: number, length: number) => {
    const readStart = performance.now();
    const bytes = new Uint8Array(
      await readSliceWithAbort(file.slice(offset, offset + length), a.abort.signal)
    );
    ctx.current(a);
    ctx.metrics.sourceReadMs += elapsedMs(readStart);
    if (bytes.length !== length) throw new Error('SOURCE_TRUNCATED');
    const hashStart = performance.now();
    const sha256 = await digestBlock(bytes);
    ctx.current(a);
    ctx.metrics.blockHashMs += elapsedMs(hashStart);
    return { bytes, sha256 };
  };

  const prefetched = new Map<
    number,
    { length: number; promise: Promise<{ bytes: Uint8Array; sha256: string }>; accounted: boolean }
  >();
  let prefetchBytes = 0;
  const updatePrefetchMemory = () => {
    if (ctx.active === a) ctx.setMemory('send-read', prefetchBytes);
  };
  const releasePrefetch = (offset: number) => {
    const entry = prefetched.get(offset);
    if (!entry) return;
    prefetched.delete(offset);
    if (entry.accounted) {
      entry.accounted = false;
      prefetchBytes = Math.max(0, prefetchBytes - entry.length);
      updatePrefetchMemory();
    }
  };
  const fillPrefetch = (fromOffset: number) => {
    if (a.paused || a.abort.signal.aborted || ctx.active !== a || ctx.disposed) return;
    for (
      let candidate = fromOffset;
      candidate < manifest.size && prefetched.size < MAX_PREFETCH_BLOCKS;
      candidate += BLOCK_BYTES
    ) {
      if (prefetched.has(candidate)) continue;
      const candidateLength = Math.min(BLOCK_BYTES, manifest.size - candidate);
      if (candidate + candidateLength - a.durable > a.credit) break;
      const promise = prepareBlock(candidate, candidateLength);
      promise.catch(() => {});
      prefetchBytes += candidateLength;
      prefetched.set(candidate, { length: candidateLength, promise, accounted: true });
      updatePrefetchMemory();
    }
  };

  try {
    for (
      let offset = a.durable, index = Math.floor(a.durable / BLOCK_BYTES);
      offset < manifest.size;
      offset += BLOCK_BYTES, index++
    ) {
      const length = Math.min(BLOCK_BYTES, manifest.size - offset);
      const hasCredit = () => offset + length - a.durable <= a.credit;
      // Time spent paused is not credit wait, so only the credit phase is timed.
      for (;;) {
        await waitForChange(() => !a.paused, ctx.changes, a.abort.signal);
        if (hasCredit()) break;
        const creditStart = performance.now();
        try {
          await waitForChange(() => a.paused || hasCredit(), ctx.changes, a.abort.signal);
        } finally {
          if (ctx.active === a) ctx.metrics.creditWaitMs += elapsedMs(creditStart);
        }
      }
      ctx.current(a);
      const cached = prefetched.get(offset);
      let prepared: { bytes: Uint8Array; sha256: string };
      if (cached) {
        try {
          prepared = await cached.promise;
        } finally {
          releasePrefetch(offset);
        }
      } else {
        prepared = await prepareBlock(offset, length);
      }
      ctx.current(a);
      const { bytes, sha256 } = prepared;
      if (a.senderHasher?.waitForCapacity) {
        await a.senderHasher.waitForCapacity(a.abort.signal);
        ctx.current(a);
      }
      a.senderHasher?.update(bytes);
      ctx.setMemory('send-block', bytes.length);

      fillPrefetch(offset + BLOCK_BYTES);

      try {
        ctx.control({ type: 'BLOCK_BEGIN', ...ctx.identity(a), index, offset, length, sha256 });
        for (let position = 0; position < length; position += ceiling) {
          await waitForChange(() => !a.paused, ctx.changes, a.abort.signal);
          ctx.current(a);
          const size = Math.min(ceiling, length - position);
          const watermarks = watermarksForRoute(ctx.deps.getRoute?.());
          if (ctx.deps.channel.bufferedAmount + size + 64 > watermarks.high) {
            ctx.metrics.bufferWaits++;
            const sendWaitStart = performance.now();
            try {
              await waitForLowWater(ctx.deps.channel, a.abort.signal, watermarks.low);
            } finally {
              if (ctx.active === a) ctx.metrics.sendWaitMs += elapsedMs(sendWaitStart);
            }
            ctx.current(a);
          }
          const encoded = codec.encode(
            index,
            offset + position,
            bytes.subarray(position, position + size)
          );
          ctx.setMemory('encoded-frame', encoded.byteLength);
          try {
            ctx.deps.channel.send(encoded);
          } finally {
            ctx.setMemory('encoded-frame', 0);
          }
          ctx.metrics.binaryFramesSent++;
          a.queued += size;
          ctx.publish();
        }
        ctx.control({ type: 'BLOCK_END', ...ctx.identity(a), index });
      } finally {
        if (ctx.active === a) ctx.setMemory('send-block', 0);
      }
    }

    let fullFileSha256: string | undefined;
    try {
      fullFileSha256 =
        a.manifest?.fullFileSha256 ??
        (a.resumeHashPromise
          ? await a.resumeHashPromise
          : a.senderHasher
            ? await a.senderHasher.digest()
            : manifest.size === 0
              ? await digestBlock(new Uint8Array(0))
              : undefined);
    } finally {
      a.senderHasher?.destroy();
      a.senderHasher = undefined;
    }
    ctx.current(a);
    if (!fullFileSha256) throw new Error('FULL_FILE_SHA_MISSING');
    a.manifest = { ...manifest, fullFileSha256 };
    if (!a.paused) a.stage = a.durable === manifest.size ? 'verifying' : 'transferring';
    ctx.publish();
    ctx.control({ type: 'FILE_END', ...ctx.identity(a), fullFileSha256 });
  } finally {
    prefetched.clear();
    prefetchBytes = 0;
    updatePrefetchMemory();
    a.senderHasher?.destroy();
    a.senderHasher = undefined;
  }
}

export function handleCheckpointAck(
  ctx: TransferContext,
  a: Active,
  message: Extract<ControlMessage, { type: 'CHECKPOINT_ACK' }>
) {
  if (
    a.mode !== 'send' ||
    message.durableOffset < a.durable ||
    message.durableOffset > a.queued ||
    (message.durableOffset !== a.manifest!.size && message.durableOffset % BLOCK_BYTES !== 0)
  )
    throw new Error('CHECKPOINT_INVALID');
  a.durable = message.durableOffset;
  a.received = Math.max(a.received, a.durable);
  a.credit = message.creditBytes;
  if (!a.paused && a.durable === a.manifest!.size && a.queued === a.manifest!.size)
    a.stage = 'verifying';
  ctx.publish();
  ctx.changed();
}

export function handleTransferProgress(
  ctx: TransferContext,
  a: Active,
  message: Extract<ControlMessage, { type: 'TRANSFER_PROGRESS' }>
) {
  if (a.mode === 'send' && message.totalBytes === a.manifest!.size) {
    a.received = Math.max(a.received, Math.min(message.bytesReceived, a.queued));
    ctx.publish();
  }
}

export function handleFileVerified(ctx: TransferContext, a: Active) {
  if (a.mode !== 'send' || a.durable !== a.manifest!.size || a.queued !== a.manifest!.size)
    throw new Error('FILE_INCOMPLETE');
  a.stage = 'verified';
  ctx.publish();
}
