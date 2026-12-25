import { createFrameCodec } from './framing';
import type { Checkpoint } from '../storage/storage-types';
import type { ControlMessage } from './protocol-types';
import { BLOCK_BYTES, CREDIT_BYTES } from './protocol-validation';
import { ReceiveBlock } from './receive';
import { waitForChange } from './send';
import { createBackgroundStreamingHasher } from './streaming-hasher';
import { addCheckpointTimings, elapsedMs, markTransferStarted } from './transfer-metrics';
import {
  isTerminalStage,
  MAX_PENDING_COMMITS,
  type Active,
  type TransferContext
} from './transfer-types';

const isStale = (ctx: TransferContext, a: Active) =>
  a.abort.signal.aborted || ctx.active !== a || ctx.disposed;

export async function acceptReceiveTransfer(
  ctx: TransferContext,
  id: string,
  reject: (id: string, code?: string) => void
) {
  const a = ctx.active;
  if (
    !a ||
    a.mode !== 'receive' ||
    a.id !== id ||
    a.accepted ||
    a.accepting ||
    a.stage !== 'awaiting-consent'
  )
    throw new Error('CONSENT_INVALID');

  a.accepting = true;
  try {
    if (ctx.deps.allowIncomingOffer && !ctx.deps.allowIncomingOffer(a.manifest!)) {
      reject(id, 'BATCH_CONSENT_REQUIRED');
      return;
    }
    a.storagePending = true;
    await ctx.deps.storage.create(a.manifest!, {
      remoteActorId: ctx.deps.authorization.remoteActorId
    });
    a.stored = true;
    a.storagePending = false;
    ctx.current(a);
    if (ctx.deps.allowIncomingOffer && !ctx.deps.allowIncomingOffer(a.manifest!)) {
      reject(id, 'BATCH_CONSENT_REQUIRED');
      return;
    }
    if (ctx.deps.openLiveExport) {
      const live = await ctx.deps.openLiveExport(a.manifest!, 0, a.abort.signal).catch(() => null);
      if (live) {
        if (a.abort.signal.aborted || ctx.active !== a || ctx.disposed) {
          await live.abort().catch(() => {});
          ctx.current(a);
          return;
        }
        a.liveExport = live;
      }
      ctx.current(a);
    }
    if (!ctx.deps.storage.handlesStreamingHash && a.manifest!.size > 0) {
      a.receiverHasher = createBackgroundStreamingHasher(bytes => {
        if (ctx.active === a) ctx.setMemory('receive-hash', bytes);
      });
    }
    a.accepted = true;
    a.stage = 'transferring';
    markTransferStarted(ctx.metrics, a);
    ctx.publish();
    ctx.control({
      type: 'FILE_ACCEPT',
      ...ctx.identity(a),
      durableOffset: 0,
      creditBytes: CREDIT_BYTES
    });
  } catch (error) {
    if (a.abort.signal.aborted) await ctx.afterAbortedStorage(a);
    else ctx.fail(ctx.code(error));
    throw error;
  } finally {
    a.storagePending = false;
  }
}

export function handleBlockBegin(
  ctx: TransferContext,
  a: Active,
  message: Extract<ControlMessage, { type: 'BLOCK_BEGIN' }>
) {
  if (a.mode !== 'receive' || !a.accepted || a.block) throw new Error('DATA_BEFORE_CONSENT');
  a.block = new ReceiveBlock(
    message.index,
    message.offset,
    message.length,
    message.sha256,
    a.manifest!,
    a.durable,
    a.nextReceiveOffset
  );
  ctx.setMemory('receive-block', message.length);
}

export async function handleBlockEnd(
  ctx: TransferContext,
  a: Active,
  message: Extract<ControlMessage, { type: 'BLOCK_END' }>
) {
  if (a.mode !== 'receive' || !a.block) throw new Error('BLOCK_SEQUENCE_INVALID');
  const commitStart = performance.now();
  const block = a.block;
  const bytes = block.finish(message.index);
  const commitLength = bytes.length;

  try {
    await waitForChange(
      () => a.pendingCommits < MAX_PENDING_COMMITS && a.liveExportBytes < 4 * BLOCK_BYTES,
      ctx.changes,
      a.abort.signal
    );
    await a.receiverHasher?.waitForCapacity?.(a.abort.signal);
  } catch (error) {
    if (isStale(ctx, a)) return;
    throw error;
  }
  if (isStale(ctx, a)) return;
  a.block = undefined;
  ctx.setMemory('receive-block', 0);
  a.nextReceiveOffset += commitLength;
  a.receiverHasher?.update(bytes);
  if (a.liveExport) {
    const live = a.liveExport;
    const accepted = live.enqueueBlock(bytes, () => {
      a.liveExportBytes = Math.max(0, a.liveExportBytes - commitLength);
      if (ctx.active === a) ctx.setMemory('live-export', a.liveExportBytes);
      ctx.changed();
    });
    if (accepted) {
      a.liveExportBytes += commitLength;
      ctx.setMemory('live-export', a.liveExportBytes);
    } else {
      a.liveExport = undefined;
    }
  }
  a.pendingCommits++;
  a.pendingCommitBytes += commitLength;
  a.storagePending = true;
  ctx.setMemory('pending-commit', a.pendingCommitBytes);

  // Start the commit now so up to MAX_PENDING_COMMITS blocks are in flight at the storage port.
  // The port serializes writes per transfer and settles checkpoints in order, which lets a
  // pipelined port overlap the next write with the current journal transaction.
  let started: Promise<Checkpoint>;
  try {
    started = ctx.deps.storage.commitBlock(a.id, block.index, bytes, block.hash);
  } catch (error) {
    started = Promise.reject(error);
  }
  let commitElapsedMs = 0;
  const commit = started.then(checkpoint => {
    commitElapsedMs = elapsedMs(commitStart);
    return checkpoint;
  });
  // The result chain below consumes the outcome in order; this keeps a later block's rejection
  // from being reported as unhandled while an earlier block is still pending.
  commit.catch(() => {});

  // Only result handling is chained, so ACKs go out in strictly increasing durableOffset order.
  const nextCommit = a.commitChain.then(async () => {
    try {
      const checkpoint = await commit;
      // An earlier block failed: its error already stopped the transfer, so never ACK past it.
      if (a.commitFailed) return;
      ctx.current(a);
      if (
        checkpoint.durableOffset !== block.offset + block.length ||
        checkpoint.nextBlockIndex !== block.index + 1
      )
        throw new Error('CHECKPOINT_INVALID');
      ctx.metrics.commitMs += commitElapsedMs;
      addCheckpointTimings(ctx.metrics, checkpoint);
      a.durable = checkpoint.durableOffset;
      ctx.publish();
      ctx.control({
        type: 'CHECKPOINT_ACK',
        ...ctx.identity(a),
        durableOffset: a.durable,
        creditBytes: CREDIT_BYTES
      });
    } catch (error) {
      // Report only the first failure; later results of this transfer are dropped.
      if (a.commitFailed) return;
      a.commitFailed = true;
      throw error;
    } finally {
      a.pendingCommits--;
      a.pendingCommitBytes = Math.max(0, a.pendingCommitBytes - commitLength);
      a.storagePending = a.pendingCommits > 0;
      if (ctx.active === a) ctx.setMemory('pending-commit', a.pendingCommitBytes);
      ctx.changed();
    }
  });
  a.commitChain = nextCommit.catch(() => {});
  void nextCommit.catch(error => {
    if (!a.abort.signal.aborted && ctx.active === a) ctx.fail(ctx.code(error));
  });
}

export function handleBinaryFrame(ctx: TransferContext, buffer: ArrayBuffer) {
  const a = ctx.active;
  if (!a || a.mode !== 'receive' || !a.accepted || !a.block || isTerminalStage(a.stage))
    throw new Error('DATA_BEFORE_CONSENT');
  if (!a.frameCodec || a.frameCodecMaxMessage !== ctx.maxMessage) {
    a.frameCodec = createFrameCodec({
      transferId: a.id,
      epoch: ctx.deps.epoch,
      fileSize: a.manifest!.size,
      maxMessageBytes: ctx.maxMessage
    });
    a.frameCodecMaxMessage = ctx.maxMessage;
  }
  let frame;
  try {
    frame = a.frameCodec.decode(buffer);
  } catch (error) {
    if ((error as Error).message === 'STALE_OR_WRONG_TRANSFER') return;
    throw error;
  }
  a.block!.append(frame, a.durable);
  a.received += frame.payload.length;
  ctx.publish();
}

export async function handleFileEnd(
  ctx: TransferContext,
  a: Active,
  message: Extract<ControlMessage, { type: 'FILE_END' }>
) {
  if (a.mode !== 'receive' || !a.accepted || a.block || a.received !== a.manifest!.size)
    throw new Error('FILE_INCOMPLETE');
  await a.commitChain;
  if (isStale(ctx, a)) return;
  if (a.durable !== a.manifest!.size) throw new Error('FILE_INCOMPLETE');
  a.stage = 'verifying';
  ctx.publish();
  const hasher = a.receiverHasher;
  let computedSha: string | undefined;
  try {
    computedSha = hasher ? await hasher.digest() : undefined;
    if (isStale(ctx, a)) return;
  } catch (error) {
    if (isStale(ctx, a)) return;
    throw error;
  } finally {
    if (a.receiverHasher === hasher) a.receiverHasher = undefined;
    hasher?.destroy();
  }
  const verified = await ctx.deps.storage.verify(a.id, message.fullFileSha256, computedSha);
  if (isStale(ctx, a)) return;
  if (!verified) throw new Error('FILE_HASH_MISMATCH');
  a.manifest = { ...a.manifest!, fullFileSha256: message.fullFileSha256 };
  await ctx.deps.storage.close(a.id);
  if (isStale(ctx, a)) return;
  a.stage = 'verified';
  ctx.publish();
  ctx.control({ type: 'FILE_VERIFIED', ...ctx.identity(a) });
}
