import type { ProgressPublisher } from './progress';
import type { KeepaliveMonitor } from './keepalive';
import type { ProtocolHandshake } from './protocol-handshake';
import { isTerminalStage, type Active, type TransferContext } from './transfer-types';

export interface LifecycleTargets {
  keepalive: KeepaliveMonitor;
  handshake: ProtocolHandshake;
  progressPublisher: ProgressPublisher;
}

export function disposeHashers(a: Active) {
  a.senderHasher?.destroy();
  a.senderHasher = undefined;
  a.receiverHasher?.destroy();
  a.receiverHasher = undefined;
}

function abortLiveExport(ctx: TransferContext, a: Active) {
  const live = a.liveExport;
  a.liveExport = undefined;
  a.liveExportBytes = 0;
  ctx.setMemory('live-export', 0);
  if (live) void live.abort().catch(() => {});
}

export function applyPauseState(ctx: TransferContext, a: Active, paused: boolean) {
  a.paused = paused;
  a.stage = paused
    ? 'paused'
    : a.mode === 'send' && a.queued === a.manifest!.size && a.durable === a.manifest!.size
      ? 'verifying'
      : 'transferring';
  ctx.publish();
  ctx.changed();
}

export async function cancelTransfer(ctx: TransferContext, keepPartial: boolean, notify: boolean) {
  const a = ctx.active;
  if (!a) return;
  if (isTerminalStage(a.stage)) {
    ctx.deps.channel.close();
    return;
  }
  if (notify) {
    try {
      ctx.control({ type: 'CANCEL', ...ctx.identity(a), keepPartial });
    } catch {}
  }
  disposeHashers(a);
  abortLiveExport(ctx, a);
  a.cancelKeep = keepPartial;
  a.stage = 'cancelled';
  a.abort.abort();
  ctx.publish();
  ctx.changed();
  ctx.deps.channel.close();
  if (a.mode === 'receive' && (a.stored || a.storagePending) && ctx.deps.storage.interrupt) {
    a.interrupting = ctx.deps.storage.interrupt(a.id);
    await a.interrupting;
    a.block = undefined;
    ctx.setMemory('receive-block', 0);
    a.stored = !!(await ctx.deps.storage.get(a.id));
  }
  await cleanupCancelledTransfer(ctx, a);
}

export function cleanupCancelledTransfer(ctx: TransferContext, a: Active): Promise<void> {
  if (!a.stored) return Promise.resolve();
  return (a.cleanup ??= (async () => {
    if (a.cancelKeep === false) await ctx.deps.storage.discard(a.id);
    else {
      await ctx.deps.storage.setStage(a.id, 'cancelled');
      await ctx.deps.storage.close(a.id);
    }
  })());
}

export async function handleAbortedStorageCleanup(ctx: TransferContext, a: Active) {
  await a.interrupting?.catch(() => {});
  if (a.stored) {
    if (a.cancelKeep !== undefined) await cleanupCancelledTransfer(ctx, a);
    else await ctx.deps.storage.close(a.id).catch(() => {});
  }
}

export function failTransfer(
  ctx: TransferContext,
  targets: Pick<LifecycleTargets, 'keepalive' | 'progressPublisher'>,
  code: string,
  notify = true
) {
  const a = ctx.active;
  if (ctx.disposed || (a && isTerminalStage(a.stage))) return;
  if (a) {
    disposeHashers(a);
    abortLiveExport(ctx, a);
    a.stage = 'failed';
    a.abort.abort();
    if (notify) {
      try {
        ctx.control({ type: 'ERROR', ...ctx.identity(a), code });
      } catch {}
    }
    ctx.publish();
    if (a.stored) {
      void ctx.deps.storage
        .setStage(a.id, 'failed')
        .then(() => ctx.deps.storage.close(a.id))
        .catch(() => {});
    }
  }
  ctx.lifetime.abort(new Error(code));
  ctx.changed();
  targets.keepalive.stop();
  targets.progressPublisher.stop();
  ctx.deps.channel.close();
}

export function handleChannelClosed(ctx: TransferContext, targets: LifecycleTargets) {
  targets.keepalive.stop();
  targets.progressPublisher.stop();
  // Local failures/cancellations abort or terminate the transfer before closing the channel;
  // do not misreport that teardown as a peer protocol mismatch.
  if (!ctx.lifetime.signal.aborted && !(ctx.active && isTerminalStage(ctx.active.stage))) {
    targets.handshake.handleChannelClosed();
  } else {
    targets.handshake.clearTimers();
  }
  ctx.lifetime.abort(new Error('CHANNEL_CLOSED'));
  ctx.changed();
  const a = ctx.active;
  if (!a || isTerminalStage(a.stage)) return;
  disposeHashers(a);
  abortLiveExport(ctx, a);
  a.paused = true;
  a.stage = 'paused';
  a.abort.abort(new Error('CHANNEL_CLOSED'));
  ctx.publish();
  ctx.changed();
  if (a.stored) void ctx.deps.storage.close(a.id).catch(() => {});
}
