import { hashSource } from './hashing';
import { CREDIT_BYTES, isUuid } from './protocol-validation';
import { resumeRecord, sameManifest, validateResumeSource } from './resume';
import type { TransferPermit } from '../pairing/session-types';
import type { TransferRecord } from '../storage/storage-types';
import type { PermitMessage, TransferContext } from './transfer-types';

/**
 * Handles transfer permit authorization/replay tracking and outgoing/incoming resume negotiation.
 */
export class ResumeNegotiation {
  private permits = new Map<string, { permit: TransferPermit; deadline: number }>();
  private used = new Map<string, number>();
  private batchUsed = new Set<string>();
  private waiting?: { offer: PermitMessage; timer: ReturnType<typeof setTimeout> };

  constructor(private readonly ctx: TransferContext) {}

  get hasWaiting() {
    return !!this.waiting;
  }

  validPermit(permit: TransferPermit, id: string, outgoing: boolean) {
    const identity = this.ctx.deps.authorization;
    return (
      isUuid(permit.permitId) &&
      permit.transferId === id &&
      permit.sessionId === identity.sessionId &&
      permit.senderId === (outgoing ? identity.localActorId : identity.remoteActorId) &&
      permit.receiverId === (outgoing ? identity.remoteActorId : identity.localActorId) &&
      Number.isFinite(Date.parse(permit.expiresAt)) &&
      Date.parse(permit.expiresAt) > Date.now() - 120_000
    );
  }

  onPermit(permit: TransferPermit) {
    if (this.ctx.disposed || !this.validPermit(permit, permit.transferId, false)) return;
    const now = Date.now();
    for (const [key, value] of this.permits) if (value.deadline <= now) this.permits.delete(key);
    for (const [key, deadline] of this.used) if (deadline <= now) this.used.delete(key);
    if (this.used.has(permit.permitId)) return;
    if (!this.permits.has(permit.permitId) && this.permits.size >= 2) return;
    this.permits.set(permit.permitId, {
      permit,
      deadline: Math.max(Date.parse(permit.expiresAt), now + 10000)
    });
    if (this.waiting?.offer.permitId === permit.permitId) {
      const offer = this.waiting.offer;
      clearTimeout(this.waiting.timer);
      this.waiting = undefined;
      this.ctx.enqueue(() => this.incomingOffer(offer));
    }
  }

  async incomingOffer(offer: PermitMessage) {
    const id = offer.type === 'RESUME_ACCEPT' ? offer.transferId : offer.manifest.transferId;
    if (
      offer.type === 'FILE_OFFER' &&
      this.ctx.deps.allowIncomingBatchOffer?.(offer.manifest, offer.permitId)
    ) {
      const batchKey = `${offer.permitId}:${id}`;
      if (this.batchUsed.has(batchKey)) {
        this.ctx.control({
          type: 'FILE_REJECT',
          epoch: this.ctx.deps.epoch,
          transferId: id,
          code: 'PERMIT_REPLAY'
        });
        return;
      }
      if (this.ctx.busy()) {
        this.ctx.control({
          type: 'FILE_REJECT',
          epoch: this.ctx.deps.epoch,
          transferId: id,
          code: 'TRANSFER_BUSY'
        });
        return;
      }
      if (this.batchUsed.size >= 2048) {
        const oldest = this.batchUsed.values().next().value;
        if (oldest !== undefined) this.batchUsed.delete(oldest);
      }
      this.batchUsed.add(batchKey);
      this.ctx.newActive(id, 'receive', offer.manifest);
      this.ctx.deps.onOffer(offer.manifest);
      return;
    }
    if (this.used.has(offer.permitId)) {
      this.ctx.control({
        type: 'FILE_REJECT',
        epoch: this.ctx.deps.epoch,
        transferId: id,
        code: 'PERMIT_REPLAY'
      });
      return;
    }
    if (offer.type === 'RESUME_ACCEPT') {
      const a = this.ctx.active;
      if (
        !a ||
        a.mode !== 'receive' ||
        !a.resuming ||
        a.id !== id ||
        a.accepted ||
        a.stage !== 'awaiting-consent' ||
        offer.durableOffset !== a.durable
      )
        throw new Error('RESUME_NOT_REQUESTED');
    } else if (this.ctx.busy()) {
      this.ctx.control({
        type: 'FILE_REJECT',
        epoch: this.ctx.deps.epoch,
        transferId: id,
        code: 'TRANSFER_BUSY'
      });
      return;
    }
    const cached = this.permits.get(offer.permitId);
    if (!cached) {
      this.waiting = {
        offer,
        timer: setTimeout(() => {
          if (this.waiting?.offer !== offer) return;
          this.waiting = undefined;
          try {
            this.ctx.control({
              type: 'FILE_REJECT',
              epoch: this.ctx.deps.epoch,
              transferId: id,
              code: 'PERMIT_MISSING'
            });
            if (offer.type === 'RESUME_ACCEPT') this.ctx.fail('PERMIT_MISSING');
          } catch {}
        }, 10000)
      };
      return;
    }
    this.permits.delete(offer.permitId);
    if (cached.deadline <= Date.now() || !this.validPermit(cached.permit, id, false)) {
      this.ctx.control({
        type: 'FILE_REJECT',
        epoch: this.ctx.deps.epoch,
        transferId: id,
        code: 'PERMIT_INVALID'
      });
      return;
    }
    if (this.used.size >= 64) throw new Error('PERMIT_LIMIT');
    this.used.set(offer.permitId, cached.deadline);
    if (offer.type === 'FILE_OFFER') {
      if (this.ctx.deps.allowIncomingOffer && !this.ctx.deps.allowIncomingOffer(offer.manifest)) {
        this.ctx.control({
          type: 'FILE_REJECT',
          epoch: this.ctx.deps.epoch,
          transferId: id,
          code: 'BATCH_CONSENT_REQUIRED'
        });
        return;
      }
      this.ctx.newActive(id, 'receive', offer.manifest);
      this.ctx.deps.onOffer(offer.manifest);
      return;
    }
    if (offer.type === 'RESUME_OFFER') {
      const record = resumeRecord(offer.manifest, offer.durableOffset);
      if (!this.ctx.deps.onResumeOffer) {
        this.ctx.control({
          type: 'FILE_REJECT',
          epoch: this.ctx.deps.epoch,
          transferId: id,
          code: 'RESUME_UNSUPPORTED'
        });
        return;
      }
      const a = this.ctx.newActive(id, 'send', offer.manifest);
      a.resuming = true;
      a.record = record;
      a.queued = a.received = a.durable = offer.durableOffset;
      a.stage = 'awaiting-consent';
      this.ctx.publish();
      this.ctx.deps.onResumeOffer(record);
      return;
    }
    const a = this.ctx.active!;
    await this.ctx.deps.storage.setStage(a.id, 'transferring');
    if (a.abort.signal.aborted || this.ctx.active !== a || this.ctx.disposed) return;
    if (this.ctx.deps.openLiveExport) {
      const live = await this.ctx.deps
        .openLiveExport(a.manifest!, a.durable, a.abort.signal)
        .catch(() => null);
      if (live) {
        if (a.abort.signal.aborted || this.ctx.active !== a || this.ctx.disposed) {
          await live.abort().catch(() => {});
          return;
        }
        a.liveExport = live;
      }
      if (a.abort.signal.aborted || this.ctx.active !== a || this.ctx.disposed) return;
    }
    a.accepted = true;
    a.stage = 'transferring';
    this.ctx.publish();
    this.ctx.control({
      type: 'FILE_ACCEPT',
      ...this.ctx.identity(a),
      durableOffset: a.durable,
      creditBytes: CREDIT_BYTES
    });
  }

  async requestResume(record: TransferRecord) {
    if (
      this.ctx.disposed ||
      this.ctx.lifetime.signal.aborted ||
      this.ctx.deps.channel.readyState !== 'open'
    )
      throw new Error('CHANNEL_CLOSED');
    if (this.ctx.busy()) throw new Error('TRANSFER_BUSY');
    this.ctx.ensureAuthority();
    const a = this.ctx.newActive(record.manifest.transferId, 'receive', record.manifest);
    a.resuming = true;
    a.stage = 'recovering';
    a.receiverHasher?.destroy();
    a.receiverHasher = undefined;
    this.ctx.publish();
    try {
      a.storagePending = true;
      const recovered = await this.ctx.deps.storage.recover(a.id);
      a.stored = true;
      a.storagePending = false;
      this.ctx.current(a);
      if (!sameManifest(record.manifest, recovered.manifest)) throw new Error('MANIFEST_MISMATCH');
      a.record = resumeRecord(recovered.manifest, recovered.checkpoint.durableOffset);
      a.durable = a.received = a.queued = a.nextReceiveOffset = a.record.checkpoint.durableOffset;
      this.ctx.publish();
      this.ctx.ensureAuthority();
      const permit = await this.ctx.deps.authorizeOffer(a.id);
      this.ctx.current(a);
      if (!this.validPermit(permit, a.id, true)) throw new Error('PERMIT_INVALID');
      await this.ctx.waitForProtocol(a.abort.signal);
      this.ctx.current(a);
      a.stage = 'awaiting-consent';
      this.ctx.publish();
      this.ctx.control({
        type: 'RESUME_OFFER',
        epoch: this.ctx.deps.epoch,
        manifest: a.manifest!,
        permitId: permit.permitId,
        durableOffset: a.durable
      });
    } catch (error) {
      if (a.abort.signal.aborted) {
        await this.ctx.afterAbortedStorage(a);
      } else {
        a.stage = 'failed';
        a.abort.abort();
        this.ctx.publish();
        if (a.stored) {
          void this.ctx.deps.storage
            .setStage(a.id, 'failed')
            .then(() => this.ctx.deps.storage.close(a.id))
            .catch(() => {});
        }
      }
      throw error;
    } finally {
      a.storagePending = false;
    }
  }

  async resume(file: File, record: TransferRecord) {
    const a = this.ctx.active;
    if (
      !a ||
      a.mode !== 'send' ||
      !a.resuming ||
      a.accepted ||
      a.stage !== 'awaiting-consent' ||
      !a.record ||
      !sameManifest(a.manifest!, record.manifest) ||
      a.durable !== record.checkpoint.durableOffset
    )
      throw new Error('RESUME_NOT_REQUESTED');
    this.ctx.ensureAuthority();
    a.file = file;
    a.stage = 'preparing';
    this.ctx.publish();
    try {
      await validateResumeSource(
        file,
        a.record,
        a.abort.signal,
        () => {},
        this.ctx.deps.prepare
          ? async (blob, signal, onProgress) =>
              (await this.ctx.deps.prepare!(blob as File, signal, onProgress)).fullFileSha256 ??
              (await hashSource(blob, signal, onProgress))
          : (blob, signal, onProgress) =>
              hashSource(blob, signal, onProgress, bytes => {
                this.ctx.metrics.maxHashBufferBytes = Math.max(
                  this.ctx.metrics.maxHashBufferBytes,
                  bytes
                );
                this.ctx.setMemory('hash-read', bytes);
              })
      );
      if (!a.manifest?.fullFileSha256 && a.durable > 0) {
        const promise = this.ctx.deps.prepare
          ? this.ctx.deps
              .prepare(file, a.abort.signal, () => {})
              .then(m => m.fullFileSha256 ?? hashSource(file, a.abort.signal, () => {}))
          : hashSource(
              file,
              a.abort.signal,
              () => {},
              bytes => {
                this.ctx.metrics.maxHashBufferBytes = Math.max(
                  this.ctx.metrics.maxHashBufferBytes,
                  bytes
                );
                this.ctx.setMemory('hash-read', bytes);
              }
            );
        promise.catch(() => {});
        a.resumeHashPromise = promise;
      }
      this.ctx.current(a);
      this.ctx.ensureAuthority();
      const permit = await this.ctx.deps.authorizeOffer(a.id);
      this.ctx.current(a);
      if (!this.validPermit(permit, a.id, true)) throw new Error('PERMIT_INVALID');
      a.stage = 'awaiting-consent';
      this.ctx.publish();
      this.ctx.control({
        type: 'RESUME_ACCEPT',
        ...this.ctx.identity(a),
        permitId: permit.permitId,
        durableOffset: a.durable,
        creditBytes: CREDIT_BYTES
      });
    } catch (error) {
      if (!a.abort.signal.aborted) {
        if (this.ctx.code(error) === 'SOURCE_MISMATCH') {
          a.stage = 'awaiting-consent';
          a.file = undefined;
          a.resumeHashPromise = undefined;
          this.ctx.publish();
        } else this.ctx.fail(this.ctx.code(error));
      }
      throw error;
    }
  }

  dispose() {
    if (this.waiting) clearTimeout(this.waiting.timer);
    this.waiting = undefined;
    this.permits.clear();
    this.used.clear();
  }
}
