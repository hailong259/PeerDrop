import type { ProtocolHandshake } from './protocol-handshake';
import type { ControlMessage } from './protocol-types';
import { handleBlockBegin, handleBlockEnd, handleFileEnd } from './receiver-pipeline';
import type { ResumeNegotiation } from './resume-negotiation';
import {
  handleCheckpointAck,
  handleFileAccept,
  handleFileVerified,
  handleTransferProgress
} from './sender-pipeline';
import type { TextMessage } from './text-protocol';
import { applyPauseState, cancelTransfer, disposeHashers } from './transfer-lifecycle';
import { isTerminalStage, type TransferContext } from './transfer-types';

export async function dispatchControlMessage(
  ctx: TransferContext,
  handshake: ProtocolHandshake,
  negotiation: ResumeNegotiation,
  message: ControlMessage
) {
  if (message.epoch !== ctx.deps.epoch) return;
  if (message.type === 'HELLO' || message.type === 'ACCEPT_PROTOCOL') {
    handshake.handleMessage(message);
    return;
  }
  if (!handshake.canCommunicate) throw new Error('PROTOCOL_REQUIRED');
  if ('batchId' in message) {
    ctx.deps.onBatchMessage?.(message);
    return;
  }
  if ('textId' in message) {
    ctx.deps.onTextMessage?.(message as TextMessage);
    return;
  }
  if (message.type === 'RESUME_AVAILABLE') {
    ctx.deps.onResumeAvailable?.(message.files);
    return;
  }
  if (
    message.type === 'FILE_OFFER' ||
    message.type === 'RESUME_OFFER' ||
    message.type === 'RESUME_ACCEPT'
  ) {
    await negotiation.incomingOffer(message);
    return;
  }
  const a = ctx.active;
  if (!a || !('transferId' in message) || message.transferId !== a.id || isTerminalStage(a.stage))
    return;
  switch (message.type) {
    case 'FILE_ACCEPT':
      handleFileAccept(ctx, a, message);
      return;
    case 'FILE_REJECT':
      a.stage = 'cancelled';
      a.abort.abort();
      disposeHashers(a);
      ctx.publish();
      if (a.stored) {
        // The sender's user declined this resume: drop it from the auto-resume candidates.
        const declinedResume =
          a.mode === 'receive' && a.resuming && message.code === 'USER_REJECTED';
        void (declinedResume ? ctx.deps.storage.setStage(a.id, 'cancelled') : Promise.resolve())
          .catch(() => {})
          .then(() => ctx.deps.storage.close(a.id))
          .catch(() => {});
      }
      return;
    case 'BLOCK_BEGIN':
      handleBlockBegin(ctx, a, message);
      return;
    case 'BLOCK_END':
      await handleBlockEnd(ctx, a, message);
      return;
    case 'CHECKPOINT_ACK':
      handleCheckpointAck(ctx, a, message);
      return;
    case 'TRANSFER_PROGRESS':
      handleTransferProgress(ctx, a, message);
      return;
    case 'FILE_END':
      await handleFileEnd(ctx, a, message);
      return;
    case 'FILE_VERIFIED':
      handleFileVerified(ctx, a);
      return;
    case 'PAUSE':
      if (!a.accepted) throw new Error('CONSENT_INVALID');
      applyPauseState(ctx, a, message.paused);
      return;
    case 'CANCEL':
      await cancelTransfer(ctx, message.keepPartial, false);
      return;
    case 'ERROR':
      ctx.fail(message.code, false);
      return;
    default:
      throw new Error('PROTOCOL_UNSUPPORTED');
  }
}
