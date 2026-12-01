import { encodeFrame, payloadCeiling } from './framing';
import { prepareManifest } from './manifest';
import type { ControlMessage } from './protocol-types';
import { BLOCK_BYTES, isUuid } from './protocol-validation';
import { digestBlock, HIGH_WATER, waitForChange, waitForLowWater } from './send';
import { createBackgroundStreamingHasher } from './streaming-hasher';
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
    const permit = await ctx.deps.authorizeOffer(a.id);
    ctx.current(a);
    if (!validPermit(permit, a.id)) throw new Error('PERMIT_INVALID');
    await ctx.waitForProtocol(a.abort.signal);
    ctx.current(a);
    a.stage = 'awaiting-consent';
    ctx.publish();
    ctx.control({
      type: 'FILE_OFFER',
      epoch: ctx.deps.epoch,
      manifest: a.manifest,
      permitId: permit.permitId
    });
  } catch (error) {
    if (!a.abort.signal.aborted) {
      a.stage = 'failed';
      a.senderHasher?.destroy();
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
  ctx.publish();
  void runSendLoop(ctx, a).catch(error => {
    if (!a.abort.signal.aborted) ctx.fail(ctx.code(error));
  });
}

export async function runSendLoop(ctx: TransferContext, a: Active) {
  const manifest = a.manifest!;
  const file = a.file!;
  const ceiling = payloadCeiling(ctx.maxMessage);
  if (a.durable === 0) {
    a.senderHasher = createBackgroundStreamingHasher();
  }

  const prepareBlock = async (offset: number, length: number) => {
    const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    ctx.current(a);
    if (bytes.length !== length) throw new Error('SOURCE_TRUNCATED');
    const sha256 = await digestBlock(bytes);
    ctx.current(a);
    return { bytes, sha256 };
  };

  let prefetched:
    { offset: number; promise: Promise<{ bytes: Uint8Array; sha256: string }> } | undefined;

  try {
    for (
      let offset = a.durable, index = Math.floor(a.durable / BLOCK_BYTES);
      offset < manifest.size;
      offset += BLOCK_BYTES, index++
    ) {
      const length = Math.min(BLOCK_BYTES, manifest.size - offset);
      await waitForChange(
        () => !a.paused && offset + length - a.durable <= a.credit,
        ctx.changes,
        a.abort.signal
      );
      ctx.current(a);
      const prepared =
        prefetched && prefetched.offset === offset
          ? await prefetched.promise
          : await prepareBlock(offset, length);
      prefetched = undefined;
      const { bytes, sha256 } = prepared;
      a.senderHasher?.update(bytes);
      ctx.setMemory('send-block', bytes.length);

      const nextOffset = offset + BLOCK_BYTES;
      if (nextOffset < manifest.size && !a.paused) {
        const nextLength = Math.min(BLOCK_BYTES, manifest.size - nextOffset);
        if (nextOffset + nextLength - a.durable <= a.credit) {
          const nextPromise = prepareBlock(nextOffset, nextLength);
          nextPromise.catch(() => {});
          prefetched = { offset: nextOffset, promise: nextPromise };
        }
      }

      try {
        ctx.control({ type: 'BLOCK_BEGIN', ...ctx.identity(a), index, offset, length, sha256 });
        for (let position = 0; position < length; position += ceiling) {
          await waitForChange(() => !a.paused, ctx.changes, a.abort.signal);
          ctx.current(a);
          const size = Math.min(ceiling, length - position);
          if (ctx.deps.channel.bufferedAmount + size + 64 > HIGH_WATER) {
            ctx.metrics.bufferWaits++;
            await waitForLowWater(ctx.deps.channel, a.abort.signal);
            ctx.current(a);
          }
          const encoded = encodeFrame(
            {
              transferId: a.id,
              epoch: ctx.deps.epoch,
              blockIndex: index,
              offset: offset + position,
              payload: bytes.subarray(position, position + size)
            },
            ctx.maxMessage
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
        ctx.setMemory('send-block', 0);
      }
    }

    const fullFileSha256 =
      a.manifest?.fullFileSha256 ??
      (a.resumeHashPromise ? await a.resumeHashPromise : await a.senderHasher?.digest());
    ctx.current(a);
    if (!fullFileSha256) throw new Error('FULL_FILE_SHA_MISSING');
    a.manifest = { ...manifest, fullFileSha256 };
    if (!a.paused) a.stage = a.durable === manifest.size ? 'verifying' : 'transferring';
    ctx.publish();
    ctx.control({ type: 'FILE_END', ...ctx.identity(a), fullFileSha256 });
  } finally {
    prefetched = undefined;
    a.senderHasher?.destroy();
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
