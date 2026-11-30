import type {
  ControlMessage,
  FileManifest,
  ResumeAvailableEntry,
  TransferProgress,
  TransferStage
} from './protocol-types';
import { parseControl, serializeControl } from './protocol-types';
import { prepareManifest } from './manifest';
import { decodeFrame, encodeFrame, payloadCeiling } from './framing';
import { BLOCK_BYTES, CONTROL_BYTES, CREDIT_BYTES, isUuid } from './protocol-validation';
import { digestBlock, HIGH_WATER, waitForChange, waitForLowWater } from './send';
import { ReceiveBlock } from './receive';
import { ProgressPublisher } from './progress';
import { ProgressRateEstimator } from './transfer-state';
import type { StoragePort, TransferRecord } from '../storage/storage-types';
import type { ControlEvent } from './resume';
import { resumeRecord, sameManifest, validateResumeSource } from './resume';
import { hashSource } from './hashing';
import type { TransferPermit } from '../pairing/session-types';
import type { BatchMessage } from './batch-types';
import type { TextMessage } from './text-protocol';
import {
  createBackgroundStreamingHasher,
  createStreamingHasher,
  type AsyncStreamingHasher,
  type StreamingHasher
} from './streaming-hasher';
const MAX_PENDING_COMMITS = 4;
const KEEPALIVE_INTERVAL_MS = 15_000;
const KEEPALIVE_TIMEOUT_MS = 45_000;
export const RELAY_MAX_BYTES = 314_572_800;
export interface TransferMetrics {
  engineBufferBytes: number;
  maxEngineBufferBytes: number;
  outstandingBytes: number;
  maxOutstandingBytes: number;
  bufferWaits: number;
  binaryFramesSent: number;
  maxHashBufferBytes: number;
  maxStorageBufferBytes: number;
}
export interface TransferDependencies {
  channel: RTCDataChannel;
  epoch: string;
  storage: StoragePort;
  authorization: { sessionId: string; localActorId: string; remoteActorId: string };
  authorizeOffer: (transferId: string) => Promise<TransferPermit>;
  onOffer: (manifest: FileManifest) => void;
  onProgress: (progress: TransferProgress) => void;
  onResumeOffer?: (record: TransferRecord) => void;
  onResumeAvailable?: (files: ResumeAvailableEntry[]) => void;
  onBatchMessage?: (message: BatchMessage) => void;
  onTextMessage?: (message: TextMessage) => void;
  getRoute?: () => 'LAN' | 'P2P' | 'TURN';
  onProtocolUnavailable?: (code: string) => void;
  allowIncomingOffer?: (manifest: FileManifest) => boolean;
  canAuthorize?: () => boolean;
  maxMessageBytes?: number;
  prepare?: (
    file: File,
    signal: AbortSignal,
    onProgress: (bytes: number) => void
  ) => Promise<FileManifest>;
}
export interface TransferController {
  readonly metrics: TransferMetrics;
  readonly progress: TransferProgress | null;
  readonly currentFile: { transferId: string; name: string; direction: 'send' | 'receive' } | null;
  readonly protocolMessageLimit: number;
  waitForProtocol(signal?: AbortSignal): Promise<void>;
  sendBatch(message: BatchMessage): void;
  sendText(message: TextMessage): void;
  sendResumeAvailable(files: ResumeAvailableEntry[]): void;
  offer(file: File, transferId?: string): Promise<void>;
  onPermit(permit: TransferPermit): void;
  accept(id: string): Promise<void>;
  reject(id: string, code?: string): void;
  requestResume(record: TransferRecord): Promise<void>;
  resume(file: File, record: TransferRecord): Promise<void>;
  handleControlEvent(event: ControlEvent): void;
  pause(): void;
  continueCurrent(): void;
  cancel(keepPartial: boolean): Promise<void>;
  dispose(): void;
}
interface Active {
  id: string;
  mode: 'send' | 'receive';
  manifest?: FileManifest;
  file?: File;
  abort: AbortController;
  stage: TransferStage;
  queued: number;
  received: number;
  durable: number;
  credit: number;
  nextReceiveOffset: number;
  pendingCommits: number;
  pendingCommitBytes: number;
  commitChain: Promise<void>;
  accepted: boolean;
  accepting: boolean;
  stored: boolean;
  paused: boolean;
  block?: ReceiveBlock;
  resuming?: boolean;
  record?: TransferRecord;
  storagePending?: boolean;
  cancelKeep?: boolean;
  cleanup?: Promise<void>;
  interrupting?: Promise<void>;
  senderHasher?: AsyncStreamingHasher;
  receiverHasher?: StreamingHasher;
  resumeHashPromise?: Promise<string>;
}
type PermitMessage = Extract<
  ControlMessage,
  { type: 'FILE_OFFER' | 'RESUME_OFFER' | 'RESUME_ACCEPT' }
>;
const terminal = (stage: TransferStage) =>
  ['verified', 'saved', 'export-pending', 'cancelled', 'failed'].includes(stage);
class Controller implements TransferController {
  private controlUnavailable = false;
  private ensureAuthority() {
    if (!(this.deps.canAuthorize?.() ?? !this.controlUnavailable))
      throw new Error('CONTROL_UNAVAILABLE');
  }
  async requestResume(record: TransferRecord) {
    if (this.disposed || this.lifetime.signal.aborted || this.deps.channel.readyState !== 'open')
      throw new Error('CHANNEL_CLOSED');
    if (this.busy()) throw new Error('TRANSFER_BUSY');
    this.ensureAuthority();
    const a = this.newActive(record.manifest.transferId, 'receive', record.manifest);
    a.resuming = true;
    a.stage = 'recovering';
    a.receiverHasher?.destroy();
    a.receiverHasher = undefined;
    this.publish();
    try {
      a.storagePending = true;
      const recovered = await this.deps.storage.recover(a.id);
      a.stored = true;
      a.storagePending = false;
      this.current(a);
      if (!sameManifest(record.manifest, recovered.manifest)) throw new Error('MANIFEST_MISMATCH');
      a.record = resumeRecord(recovered.manifest, recovered.checkpoint.durableOffset);
      a.durable = a.received = a.queued = a.nextReceiveOffset = a.record.checkpoint.durableOffset;
      this.publish();
      this.ensureAuthority();
      const permit = await this.deps.authorizeOffer(a.id);
      this.current(a);
      if (!this.validPermit(permit, a.id, true)) throw new Error('PERMIT_INVALID');
      await this.waitForProtocol(a.abort.signal);
      this.current(a);
      a.stage = 'awaiting-consent';
      this.publish();
      this.control({
        type: 'RESUME_OFFER',
        epoch: this.deps.epoch,
        manifest: a.manifest!,
        permitId: permit.permitId,
        durableOffset: a.durable
      });
    } catch (error) {
      if (a.abort.signal.aborted) await this.afterAbortedStorage(a);
      else this.fail(this.code(error));
      throw error;
    } finally {
      a.storagePending = false;
    }
  }
  async resume(file: File, record: TransferRecord) {
    const a = this.active;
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
    this.ensureAuthority();
    a.file = file;
    a.stage = 'preparing';
    this.publish();
    try {
      await validateResumeSource(
        file,
        a.record,
        a.abort.signal,
        () => {},
        this.deps.prepare
          ? async (blob, signal, onProgress) =>
              (await this.deps.prepare!(blob as File, signal, onProgress)).fullFileSha256 ??
              (await hashSource(blob, signal, onProgress))
          : (blob, signal, onProgress) =>
              hashSource(blob, signal, onProgress, bytes => {
                this.metrics.maxHashBufferBytes = Math.max(this.metrics.maxHashBufferBytes, bytes);
                this.setMemory('hash-read', bytes);
              })
      );
      if (!a.manifest?.fullFileSha256 && a.durable > 0) {
        const promise = this.deps.prepare
          ? this.deps
              .prepare(file, a.abort.signal, () => {})
              .then(m => m.fullFileSha256 ?? hashSource(file, a.abort.signal, () => {}))
          : hashSource(
              file,
              a.abort.signal,
              () => {},
              bytes => {
                this.metrics.maxHashBufferBytes = Math.max(this.metrics.maxHashBufferBytes, bytes);
                this.setMemory('hash-read', bytes);
              }
            );
        promise.catch(() => {});
        a.resumeHashPromise = promise;
      }
      this.current(a);
      this.ensureAuthority();
      const permit = await this.deps.authorizeOffer(a.id);
      this.current(a);
      if (!this.validPermit(permit, a.id, true)) throw new Error('PERMIT_INVALID');
      a.stage = 'awaiting-consent';
      this.publish();
      this.control({
        type: 'RESUME_ACCEPT',
        ...this.identity(a),
        permitId: permit.permitId,
        durableOffset: a.durable,
        creditBytes: CREDIT_BYTES
      });
    } catch (error) {
      if (!a.abort.signal.aborted) {
        if (this.code(error) === 'SOURCE_MISMATCH') {
          a.stage = 'awaiting-consent';
          a.file = undefined;
          a.resumeHashPromise = undefined;
          this.publish();
        } else this.fail(this.code(error));
      }
      throw error;
    }
  }
  handleControlEvent(event: ControlEvent) {
    if (event.sessionId !== this.deps.authorization.sessionId) return;
    if (event.type === 'user-closed') {
      void this.cancelLocal(true, true).catch(() => {});
      return;
    }
    this.controlUnavailable = true;
  }
  readonly metrics: TransferMetrics = {
    engineBufferBytes: 0,
    maxEngineBufferBytes: 0,
    outstandingBytes: 0,
    maxOutstandingBytes: 0,
    bufferWaits: 0,
    binaryFramesSent: 0,
    maxHashBufferBytes: 0,
    maxStorageBufferBytes: 0
  };
  progress: TransferProgress | null = null;
  private active?: Active;
  private disposed = false;
  private protocolReady = false;
  private peerHelloAccepted = false;
  private protocolUnavailable = false;
  private maxMessage: number;
  private changes = new EventTarget();
  private lifetime = new AbortController();
  private memory = new Map<string, number>();
  private chain = Promise.resolve();
  private queuedMessages = 0;
  private queuedBytes = 0;
  private permits = new Map<string, { permit: TransferPermit; deadline: number }>();
  private used = new Map<string, number>();
  private waiting?: { offer: PermitMessage; timer: ReturnType<typeof setTimeout> };
  private protocolTimer: ReturnType<typeof setTimeout>;
  private protocolRetry: ReturnType<typeof setInterval>;
  private keepaliveTimer?: ReturnType<typeof setInterval>;
  private lastInboundAt = 0;
  private lastKeepaliveTickAt = 0;
  private stopLifecycleListeners?: () => void;
  private unsubscribeBuffer?: () => void;
  private progressPublisher: ProgressPublisher;
  private rates = new ProgressRateEstimator();
  constructor(private deps: TransferDependencies) {
    if (!isUuid(deps.epoch)) throw new Error('EPOCH_INVALID');
    this.maxMessage = payloadCeiling(deps.maxMessageBytes ?? 0) + 64;
    this.progressPublisher = new ProgressPublisher(value => {
      const a = this.active;
      if (
        !a ||
        a.mode !== 'receive' ||
        !a.accepted ||
        a.id !== value.transferId ||
        this.disposed ||
        this.deps.channel.readyState !== 'open'
      )
        return;
      try {
        this.control({
          type: 'TRANSFER_PROGRESS',
          ...this.identity(a),
          bytesReceived: value.bytesReceived,
          durableOffset: value.durableOffset,
          totalBytes: value.totalBytes,
          stage: value.stage
        });
      } catch {}
    });
    this.unsubscribeBuffer = deps.storage.onBuffer?.(bytes => {
      this.metrics.maxStorageBufferBytes = Math.max(this.metrics.maxStorageBufferBytes, bytes);
      this.setMemory('storage-read', bytes);
    });
    deps.channel.binaryType = 'arraybuffer';
    deps.channel.addEventListener('message', this.message);
    deps.channel.addEventListener('close', this.closed);
    deps.channel.addEventListener('error', this.closed);
    this.protocolTimer = setTimeout(() => {
      if (!this.protocolReady) this.rejectProtocol();
    }, 5000);
    this.protocolRetry = setInterval(() => {
      if (this.protocolReady || this.protocolUnavailable || this.deps.channel.readyState !== 'open')
        return;
      try {
        this.hello();
      } catch {
        this.rejectProtocol();
      }
    }, 300);
    this.hello();
  }
  private hello() {
    this.control({
      type: 'HELLO',
      epoch: this.deps.epoch,
      protocolVersion: 2,
      maxMessageBytes: this.maxMessage,
      integrityBlockSize: BLOCK_BYTES
    });
  }
  get currentFile() {
    const file = this.active;
    const name = file?.manifest?.name ?? file?.file?.name;
    return file && name ? { transferId: file.id, name, direction: file.mode } : null;
  }
  private clearProtocolTimers() {
    clearTimeout(this.protocolTimer);
    clearInterval(this.protocolRetry);
  }
  private startKeepalive() {
    if (
      this.keepaliveTimer !== undefined ||
      this.disposed ||
      this.deps.channel.readyState !== 'open'
    )
      return;
    const initialNow = Date.now();
    this.lastInboundAt = initialNow;
    this.lastKeepaliveTickAt = initialNow;

    const onTabResume = () => {
      if (this.disposed || this.deps.channel.readyState !== 'open') {
        this.stopKeepalive();
        return;
      }
      const now = Date.now();
      this.lastInboundAt = now;
      this.lastKeepaliveTickAt = now;
      this.sendKeepalivePing();
    };

    const doc = typeof document !== 'undefined' ? document : undefined;
    if (doc && typeof doc.addEventListener === 'function') {
      const handleVisibility = () => {
        if (doc.visibilityState === 'visible') onTabResume();
      };
      doc.addEventListener('visibilitychange', handleVisibility);
      doc.addEventListener('resume', onTabResume);
      this.stopLifecycleListeners = () => {
        if (typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('visibilitychange', handleVisibility);
          doc.removeEventListener('resume', onTabResume);
        }
      };
    }

    this.keepaliveTimer = setInterval(() => {
      if (this.disposed || this.deps.channel.readyState !== 'open') {
        this.stopKeepalive();
        return;
      }
      const now = Date.now();
      const elapsedSinceTick = now - this.lastKeepaliveTickAt;
      this.lastKeepaliveTickAt = now;
      if (elapsedSinceTick > KEEPALIVE_INTERVAL_MS * 2) {
        this.lastInboundAt = now;
        this.sendKeepalivePing();
        return;
      }
      if (now - this.lastInboundAt >= KEEPALIVE_TIMEOUT_MS) {
        this.stopKeepalive();
        this.deps.channel.close();
        return;
      }
      this.sendKeepalivePing();
    }, KEEPALIVE_INTERVAL_MS);
  }
  private sendKeepalivePing() {
    if (this.deps.channel.bufferedAmount <= HIGH_WATER) {
      try {
        this.control({ type: 'PING', epoch: this.deps.epoch });
      } catch {}
    }
  }
  private stopKeepalive() {
    if (this.keepaliveTimer !== undefined) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = undefined;
    }
    this.stopLifecycleListeners?.();
    this.stopLifecycleListeners = undefined;
  }
  get protocolMessageLimit() {
    return this.maxMessage;
  }
  async waitForProtocol(signal: AbortSignal = this.lifetime.signal) {
    await waitForChange(() => this.protocolReady || this.protocolUnavailable, this.changes, signal);
    if (this.protocolUnavailable) throw new Error('PROTOCOL_UNSUPPORTED');
  }
  sendBatch(message: BatchMessage) {
    if ((!this.protocolReady && !this.peerHelloAccepted) || message.epoch !== this.deps.epoch)
      throw new Error('PROTOCOL_REQUIRED');
    this.control(message);
  }
  sendText(message: TextMessage) {
    if ((!this.protocolReady && !this.peerHelloAccepted) || message.epoch !== this.deps.epoch)
      throw new Error('PROTOCOL_REQUIRED');
    this.control(message);
  }
  sendResumeAvailable(files: ResumeAvailableEntry[]) {
    if (
      this.disposed ||
      this.protocolUnavailable ||
      (!this.protocolReady && !this.peerHelloAccepted) ||
      this.deps.channel.readyState !== 'open' ||
      files.length === 0
    )
      return;
    const budget = Math.min(CONTROL_BYTES, this.maxMessage);
    const packed: ResumeAvailableEntry[] = [];
    const encoder = new TextEncoder();
    for (const entry of files.slice(0, 16)) {
      const candidate = [...packed, entry];
      const bytes = encoder.encode(
        JSON.stringify({ type: 'RESUME_AVAILABLE', epoch: this.deps.epoch, files: candidate })
      ).length;
      if (bytes > budget) break;
      packed.push(entry);
    }
    if (packed.length === 0) return;
    this.control({ type: 'RESUME_AVAILABLE', epoch: this.deps.epoch, files: packed });
  }
  private rejectProtocol() {
    if (this.protocolUnavailable) return;
    this.clearProtocolTimers();
    this.protocolUnavailable = true;
    this.changed();
    this.deps.onProtocolUnavailable?.('PROTOCOL_UNSUPPORTED');
    this.fail('PROTOCOL_UNSUPPORTED', false);
  }
  private setMemory(key: string, bytes: number) {
    this.memory.set(key, bytes);
    this.metrics.engineBufferBytes = [...this.memory.values()].reduce((sum, n) => sum + n, 0);
    this.metrics.maxEngineBufferBytes = Math.max(
      this.metrics.maxEngineBufferBytes,
      this.metrics.engineBufferBytes
    );
  }
  private changed() {
    this.changes.dispatchEvent(new Event('change'));
  }
  private publish() {
    const a = this.active;
    if (!a) return;
    this.metrics.outstandingBytes = a.mode === 'send' ? a.queued - a.durable : 0;
    this.metrics.maxOutstandingBytes = Math.max(
      this.metrics.maxOutstandingBytes,
      this.metrics.outstandingBytes
    );
    this.progress = this.rates.update(
      {
        transferId: a.id,
        stage: a.stage,
        bytesQueued: a.queued,
        bytesReceived: a.received,
        durableOffset: a.durable,
        totalBytes: a.manifest?.size ?? a.file?.size ?? 0,
        bytesPerSecond: null,
        etaSeconds: null,
        updatedAt: Date.now()
      },
      performance.now()
    );
    this.deps.onProgress({ ...this.progress });
    this.progressPublisher.publish(this.progress);
  }
  private control(value: ControlMessage) {
    if (this.disposed || this.deps.channel.readyState !== 'open') throw new Error('CHANNEL_CLOSED');
    const json = serializeControl(value),
      length = new TextEncoder().encode(json).length;
    if (length > this.maxMessage) throw new Error('PROTOCOL_UNSUPPORTED');
    this.setMemory('encoded-control', length);
    try {
      this.deps.channel.send(json);
    } finally {
      this.setMemory('encoded-control', 0);
    }
  }
  private identity(a: Active) {
    return { epoch: this.deps.epoch, transferId: a.id };
  }
  private current(a: Active) {
    a.abort.signal.throwIfAborted();
    if (this.active !== a || this.disposed) throw new Error('TRANSFER_REPLACED');
  }
  private busy() {
    return !!this.waiting || (!!this.active && !terminal(this.active.stage));
  }
  private newActive(id: string, mode: 'send' | 'receive', manifest?: FileManifest): Active {
    this.active?.abort.abort();
    this.active?.senderHasher?.destroy();
    this.active?.receiverHasher?.destroy();
    const active: Active = {
      id,
      mode,
      manifest,
      abort: new AbortController(),
      stage: mode === 'send' ? 'preparing' : 'awaiting-consent',
      queued: 0,
      received: 0,
      durable: 0,
      credit: CREDIT_BYTES,
      nextReceiveOffset: 0,
      pendingCommits: 0,
      pendingCommitBytes: 0,
      commitChain: Promise.resolve(),
      accepted: false,
      accepting: false,
      stored: false,
      paused: false,
      receiverHasher:
        mode === 'receive' && !this.deps.storage.handlesStreamingHash
          ? createStreamingHasher()
          : undefined
    };
    this.active = active;
    this.publish();
    return active;
  }
  async offer(file: File, transferId = crypto.randomUUID()) {
    if (this.disposed || this.lifetime.signal.aborted || this.deps.channel.readyState !== 'open')
      throw new Error('CHANNEL_CLOSED');
    if (this.busy()) throw new Error('TRANSFER_BUSY');
    if (this.deps.getRoute?.() === 'TURN' && file.size > RELAY_MAX_BYTES)
      throw new Error('RELAY_LIMIT_EXCEEDED');
    this.ensureAuthority();
    if (!isUuid(transferId)) throw new Error('TRANSFER_ID_INVALID');
    const a = this.newActive(transferId, 'send');
    a.file = file;
    this.publish();
    try {
      const prepared = await (this.deps.prepare
        ? this.deps.prepare(file, a.abort.signal, () => {})
        : prepareManifest(
            file,
            a.abort.signal,
            () => {},
            bytes => {
              this.metrics.maxHashBufferBytes = Math.max(this.metrics.maxHashBufferBytes, bytes);
              this.setMemory('hash-read', bytes);
            }
          ));
      this.current(a);
      a.manifest = { ...prepared, transferId: a.id };
      this.ensureAuthority();
      const permit = await this.deps.authorizeOffer(a.id);
      this.current(a);
      if (!this.validPermit(permit, a.id, true)) throw new Error('PERMIT_INVALID');
      await this.waitForProtocol(a.abort.signal);
      this.current(a);
      a.stage = 'awaiting-consent';
      this.publish();
      this.control({
        type: 'FILE_OFFER',
        epoch: this.deps.epoch,
        manifest: a.manifest,
        permitId: permit.permitId
      });
    } catch (error) {
      if (!a.abort.signal.aborted) {
        a.stage = 'failed';
        a.senderHasher?.destroy();
        a.abort.abort();
        this.publish();
      }
      throw error;
    }
  }
  private validPermit(permit: TransferPermit, id: string, outgoing: boolean) {
    const identity = this.deps.authorization;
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
    if (this.disposed || !this.validPermit(permit, permit.transferId, false)) return;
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
      this.chain = this.chain
        .then(() => this.incomingOffer(offer))
        .catch(error => this.fail(this.code(error)));
    }
  }
  private async incomingOffer(offer: PermitMessage) {
    const id = offer.type === 'RESUME_ACCEPT' ? offer.transferId : offer.manifest.transferId;
    if (this.used.has(offer.permitId)) {
      this.control({
        type: 'FILE_REJECT',
        epoch: this.deps.epoch,
        transferId: id,
        code: 'PERMIT_REPLAY'
      });
      return;
    }
    if (offer.type === 'RESUME_ACCEPT') {
      const a = this.active;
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
    } else if (this.busy()) {
      this.control({
        type: 'FILE_REJECT',
        epoch: this.deps.epoch,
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
            this.control({
              type: 'FILE_REJECT',
              epoch: this.deps.epoch,
              transferId: id,
              code: 'PERMIT_MISSING'
            });
            if (offer.type === 'RESUME_ACCEPT') this.fail('PERMIT_MISSING');
          } catch {}
        }, 10000)
      };
      return;
    }
    this.permits.delete(offer.permitId);
    if (cached.deadline <= Date.now() || !this.validPermit(cached.permit, id, false)) {
      this.control({
        type: 'FILE_REJECT',
        epoch: this.deps.epoch,
        transferId: id,
        code: 'PERMIT_INVALID'
      });
      return;
    }
    if (this.used.size >= 64) throw new Error('PERMIT_LIMIT');
    this.used.set(offer.permitId, cached.deadline);
    if (offer.type === 'FILE_OFFER') {
      if (this.deps.allowIncomingOffer && !this.deps.allowIncomingOffer(offer.manifest)) {
        this.control({
          type: 'FILE_REJECT',
          epoch: this.deps.epoch,
          transferId: id,
          code: 'BATCH_CONSENT_REQUIRED'
        });
        return;
      }
      this.newActive(id, 'receive', offer.manifest);
      this.deps.onOffer(offer.manifest);
      return;
    }
    if (offer.type === 'RESUME_OFFER') {
      const record = resumeRecord(offer.manifest, offer.durableOffset);
      if (!this.deps.onResumeOffer) {
        this.control({
          type: 'FILE_REJECT',
          epoch: this.deps.epoch,
          transferId: id,
          code: 'RESUME_UNSUPPORTED'
        });
        return;
      }
      const a = this.newActive(id, 'send', offer.manifest);
      a.resuming = true;
      a.record = record;
      a.queued = a.received = a.durable = offer.durableOffset;
      a.stage = 'awaiting-consent';
      this.publish();
      this.deps.onResumeOffer(record);
      return;
    }
    const a = this.active!;
    await this.deps.storage.setStage(a.id, 'transferring');
    this.current(a);
    a.accepted = true;
    a.stage = 'transferring';
    this.publish();
    this.control({
      type: 'FILE_ACCEPT',
      ...this.identity(a),
      durableOffset: a.durable,
      creditBytes: CREDIT_BYTES
    });
  }
  async accept(id: string) {
    const a = this.active;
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
      if (this.deps.allowIncomingOffer && !this.deps.allowIncomingOffer(a.manifest!)) {
        this.reject(id, 'BATCH_CONSENT_REQUIRED');
        return;
      }
      a.storagePending = true;
      await this.deps.storage.create(a.manifest!);
      a.stored = true;
      a.storagePending = false;
      this.current(a);
      if (this.deps.allowIncomingOffer && !this.deps.allowIncomingOffer(a.manifest!)) {
        this.reject(id, 'BATCH_CONSENT_REQUIRED');
        return;
      }
      a.accepted = true;
      a.stage = 'transferring';
      this.publish();
      this.control({
        type: 'FILE_ACCEPT',
        ...this.identity(a),
        durableOffset: 0,
        creditBytes: CREDIT_BYTES
      });
    } catch (error) {
      if (a.abort.signal.aborted) await this.afterAbortedStorage(a);
      else this.fail(this.code(error));
      throw error;
    } finally {
      a.storagePending = false;
    }
  }
  reject(id: string, code = 'USER_REJECTED') {
    const a = this.active;
    if (!a || a.id !== id || (a.mode !== 'receive' && !a.resuming) || a.accepted) return;
    this.control({ type: 'FILE_REJECT', ...this.identity(a), code });
    a.stage = 'cancelled';
    a.abort.abort();
    a.senderHasher?.destroy();
    a.receiverHasher?.destroy();
    this.publish();
    if (a.stored) void this.deps.storage.close(a.id).catch(() => {});
  }
  private message = (event: MessageEvent) => {
    if (this.disposed) return;
    const value: unknown = event.data;
    const length =
      typeof value === 'string'
        ? value.length > CONTROL_BYTES
          ? Infinity
          : new TextEncoder().encode(value).length
        : value instanceof ArrayBuffer
          ? value.byteLength
          : Infinity;
    if (
      length > (typeof value === 'string' ? CONTROL_BYTES : this.maxMessage) ||
      this.queuedMessages >= 2048 ||
      this.queuedBytes + length > CREDIT_BYTES + BLOCK_BYTES
    ) {
      this.fail('RECEIVE_QUEUE_LIMIT');
      return;
    }
    let parsed: ControlMessage | undefined;
    if (typeof value === 'string') {
      try {
        parsed = parseControl(value, this.maxMessage);
      } catch (error) {
        this.fail(this.code(error));
        return;
      }
      if (parsed.epoch === this.deps.epoch) {
        this.lastInboundAt = Date.now();
        if (
          (this.protocolReady || this.peerHelloAccepted) &&
          (parsed.type === 'PING' || parsed.type === 'PONG')
        ) {
          if (parsed.type === 'PING')
            try {
              this.control({ type: 'PONG', epoch: this.deps.epoch });
            } catch {}
          return;
        }
      }
      const a = this.active;
      // File control must remain responsive while a worker write/flush is
      // awaiting completion. It never advances bytes or durable credit.
      if (
        a &&
        !terminal(a.stage) &&
        parsed.epoch === this.deps.epoch &&
        'transferId' in parsed &&
        parsed.transferId === a.id
      ) {
        if (parsed.type === 'PAUSE' && a.accepted) {
          this.applyPause(a, parsed.paused);
          return;
        }
        if (parsed.type === 'CANCEL') {
          void this.cancelLocal(parsed.keepPartial, false).catch(() => {});
          return;
        }
      }
    } else {
      this.lastInboundAt = Date.now();
    }
    this.queuedMessages++;
    this.queuedBytes += length;
    this.setMemory('queue', this.queuedBytes);
    this.chain = this.chain
      .then(async () => {
        this.queuedMessages--;
        this.queuedBytes -= length;
        this.setMemory('queue', this.queuedBytes);
        if (this.disposed) return;
        this.setMemory('inbound-message', length);
        try {
          if (parsed) await this.handle(parsed);
          else await this.data(value as ArrayBuffer);
        } finally {
          this.setMemory('inbound-message', 0);
        }
      })
      .catch(error => this.fail(this.code(error)));
  };
  private async handle(message: ControlMessage) {
    if (message.epoch !== this.deps.epoch) return;
    if (message.type === 'HELLO' || message.type === 'ACCEPT_PROTOCOL') {
      if (message.protocolVersion !== 2) {
        this.rejectProtocol();
        return;
      }
      if (!this.protocolReady) this.maxMessage = Math.min(this.maxMessage, message.maxMessageBytes);
      if (message.type === 'HELLO') {
        this.control({
          type: 'ACCEPT_PROTOCOL',
          epoch: this.deps.epoch,
          protocolVersion: 2,
          maxMessageBytes: this.maxMessage,
          integrityBlockSize: BLOCK_BYTES
        });
        this.peerHelloAccepted = true;
        this.startKeepalive();
      } else {
        this.protocolReady = true;
        this.clearProtocolTimers();
        this.startKeepalive();
        this.changed();
      }
      return;
    }
    if (!this.protocolReady && !this.peerHelloAccepted) throw new Error('PROTOCOL_REQUIRED');
    if ('batchId' in message) {
      this.deps.onBatchMessage?.(message);
      return;
    }
    if ('textId' in message) {
      this.deps.onTextMessage?.(message as TextMessage);
      return;
    }
    if (message.type === 'RESUME_AVAILABLE') {
      this.deps.onResumeAvailable?.(message.files);
      return;
    }
    if (
      message.type === 'FILE_OFFER' ||
      message.type === 'RESUME_OFFER' ||
      message.type === 'RESUME_ACCEPT'
    ) {
      await this.incomingOffer(message);
      return;
    }
    const a = this.active;
    if (!a || !('transferId' in message) || message.transferId !== a.id || terminal(a.stage))
      return;
    switch (message.type) {
      case 'FILE_ACCEPT': {
        if (
          a.mode !== 'send' ||
          a.accepted ||
          message.durableOffset !== (a.resuming ? a.durable : 0)
        )
          throw new Error('CONSENT_INVALID');
        a.accepted = true;
        a.credit = message.creditBytes;
        a.stage = 'transferring';
        this.publish();
        void this.send(a).catch(error => {
          if (!a.abort.signal.aborted) this.fail(this.code(error));
        });
        return;
      }
      case 'FILE_REJECT':
        a.stage = 'cancelled';
        a.abort.abort();
        a.senderHasher?.destroy();
        a.receiverHasher?.destroy();
        this.publish();
        if (a.stored) void this.deps.storage.close(a.id).catch(() => {});
        return;
      case 'BLOCK_BEGIN':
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
        this.setMemory('receive-block', message.length);
        return;
      case 'BLOCK_END': {
        if (a.mode !== 'receive' || !a.block) throw new Error('BLOCK_SEQUENCE_INVALID');
        const block = a.block,
          bytes = block.finish(message.index),
          commitLength = bytes.length;
        await waitForChange(
          () => a.pendingCommits < MAX_PENDING_COMMITS,
          this.changes,
          a.abort.signal
        );
        this.current(a);
        a.block = undefined;
        this.setMemory('receive-block', 0);
        a.nextReceiveOffset += commitLength;
        a.receiverHasher?.update(bytes);
        a.pendingCommits++;
        a.pendingCommitBytes += commitLength;
        a.storagePending = true;
        this.setMemory('pending-commit', a.pendingCommitBytes);
        const nextCommit = a.commitChain.then(async () => {
          try {
            if (a.abort.signal.aborted || this.active !== a || this.disposed) return;
            const checkpoint = await this.deps.storage.commitBlock(
              a.id,
              block.index,
              bytes,
              block.hash
            );
            this.current(a);
            if (
              checkpoint.durableOffset !== block.offset + block.length ||
              checkpoint.nextBlockIndex !== block.index + 1
            )
              throw new Error('CHECKPOINT_INVALID');
            a.durable = checkpoint.durableOffset;
            this.publish();
            this.control({
              type: 'CHECKPOINT_ACK',
              ...this.identity(a),
              durableOffset: a.durable,
              creditBytes: CREDIT_BYTES
            });
          } finally {
            a.pendingCommits--;
            a.pendingCommitBytes = Math.max(0, a.pendingCommitBytes - commitLength);
            a.storagePending = a.pendingCommits > 0;
            if (this.active === a) this.setMemory('pending-commit', a.pendingCommitBytes);
            this.changed();
          }
        });
        a.commitChain = nextCommit.catch(() => {});
        void nextCommit.catch(error => {
          if (!a.abort.signal.aborted && this.active === a) this.fail(this.code(error));
        });
        return;
      }
      case 'CHECKPOINT_ACK':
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
        this.publish();
        this.changed();
        return;
      case 'TRANSFER_PROGRESS':
        if (a.mode === 'send' && message.totalBytes === a.manifest!.size) {
          a.received = Math.max(a.received, Math.min(message.bytesReceived, a.queued));
          this.publish();
        }
        return;
      case 'FILE_END':
        if (a.mode !== 'receive' || !a.accepted || a.block || a.received !== a.manifest!.size)
          throw new Error('FILE_INCOMPLETE');
        await a.commitChain;
        this.current(a);
        if (a.durable !== a.manifest!.size) throw new Error('FILE_INCOMPLETE');
        a.stage = 'verifying';
        this.publish();
        const computedSha = a.receiverHasher ? a.receiverHasher.digest() : undefined;
        a.receiverHasher = undefined;
        if (!(await this.deps.storage.verify(a.id, message.fullFileSha256, computedSha)))
          throw new Error('FILE_HASH_MISMATCH');
        this.current(a);
        a.manifest = { ...a.manifest!, fullFileSha256: message.fullFileSha256 };
        await this.deps.storage.setStage(a.id, 'verified');
        await this.deps.storage.close(a.id);
        a.stage = 'verified';
        this.publish();
        this.control({ type: 'FILE_VERIFIED', ...this.identity(a) });
        return;
      case 'FILE_VERIFIED':
        if (a.mode !== 'send' || a.durable !== a.manifest!.size || a.queued !== a.manifest!.size)
          throw new Error('FILE_INCOMPLETE');
        a.stage = 'verified';
        this.publish();
        return;
      case 'PAUSE':
        if (!a.accepted) throw new Error('CONSENT_INVALID');
        this.applyPause(a, message.paused);
        return;
      case 'CANCEL':
        await this.cancelLocal(message.keepPartial, false);
        return;
      case 'ERROR':
        this.fail(message.code, false);
        return;
      default:
        throw new Error('PROTOCOL_UNSUPPORTED');
    }
  }
  private async data(buffer: ArrayBuffer) {
    const a = this.active;
    if (!a || a.mode !== 'receive' || !a.accepted || !a.block || terminal(a.stage))
      throw new Error('DATA_BEFORE_CONSENT');
    let frame;
    try {
      frame = decodeFrame(buffer, {
        transferId: a.id,
        epoch: this.deps.epoch,
        fileSize: a.manifest!.size,
        maxMessageBytes: this.maxMessage
      });
    } catch (error) {
      if ((error as Error).message === 'STALE_OR_WRONG_TRANSFER') return;
      throw error;
    }
    a.block.append(frame, a.durable);
    a.received += frame.payload.length;
    this.publish();
  }
  private async send(a: Active) {
    const manifest = a.manifest!,
      file = a.file!;
    const ceiling = payloadCeiling(this.maxMessage);
    if (a.durable === 0) {
      a.senderHasher = createBackgroundStreamingHasher();
    }
    const prepareBlock = async (offset: number, length: number) => {
      const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
      this.current(a);
      if (bytes.length !== length) throw new Error('SOURCE_TRUNCATED');
      const sha256 = await digestBlock(bytes);
      this.current(a);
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
          this.changes,
          a.abort.signal
        );
        this.current(a);
        const prepared =
          prefetched && prefetched.offset === offset
            ? await prefetched.promise
            : await prepareBlock(offset, length);
        prefetched = undefined;
        const { bytes, sha256 } = prepared;
        a.senderHasher?.update(bytes);
        this.setMemory('send-block', bytes.length);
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
          this.control({ type: 'BLOCK_BEGIN', ...this.identity(a), index, offset, length, sha256 });
          for (let position = 0; position < length; position += ceiling) {
            await waitForChange(() => !a.paused, this.changes, a.abort.signal);
            this.current(a);
            const size = Math.min(ceiling, length - position);
            if (this.deps.channel.bufferedAmount + size + 64 > HIGH_WATER) {
              this.metrics.bufferWaits++;
              await waitForLowWater(this.deps.channel, a.abort.signal);
              this.current(a);
            }
            const encoded = encodeFrame(
              {
                transferId: a.id,
                epoch: this.deps.epoch,
                blockIndex: index,
                offset: offset + position,
                payload: bytes.subarray(position, position + size)
              },
              this.maxMessage
            );
            this.setMemory('encoded-frame', encoded.byteLength);
            try {
              this.deps.channel.send(encoded);
            } finally {
              this.setMemory('encoded-frame', 0);
            }
            this.metrics.binaryFramesSent++;
            a.queued += size;
            this.publish();
          }
          this.control({ type: 'BLOCK_END', ...this.identity(a), index });
        } finally {
          this.setMemory('send-block', 0);
        }
      }
      const fullFileSha256 =
        a.manifest?.fullFileSha256 ??
        (a.resumeHashPromise ? await a.resumeHashPromise : await a.senderHasher?.digest());
      this.current(a);
      if (!fullFileSha256) throw new Error('FULL_FILE_SHA_MISSING');
      a.manifest = { ...manifest, fullFileSha256 };
      if (!a.paused) a.stage = a.durable === manifest.size ? 'verifying' : 'transferring';
      this.publish();
      this.control({ type: 'FILE_END', ...this.identity(a), fullFileSha256 });
    } finally {
      prefetched = undefined;
      a.senderHasher?.destroy();
    }
  }
  private applyPause(a: Active, paused: boolean) {
    a.paused = paused;
    a.stage = paused
      ? 'paused'
      : a.mode === 'send' && a.queued === a.manifest!.size && a.durable === a.manifest!.size
        ? 'verifying'
        : 'transferring';
    this.publish();
    this.changed();
  }
  pause() {
    const a = this.active;
    if (!a || !a.accepted || terminal(a.stage)) return;
    this.applyPause(a, true);
    this.control({ type: 'PAUSE', ...this.identity(a), paused: true });
  }
  continueCurrent() {
    const a = this.active;
    if (
      !a ||
      !a.accepted ||
      a.stage !== 'paused' ||
      a.abort.signal.aborted ||
      this.deps.channel.readyState !== 'open'
    )
      return;
    this.applyPause(a, false);
    this.control({ type: 'PAUSE', ...this.identity(a), paused: false });
  }
  async cancel(keepPartial: boolean) {
    await this.cancelLocal(keepPartial, true);
  }
  private async cancelLocal(keepPartial: boolean, notify: boolean) {
    const a = this.active;
    if (!a) return;
    if (terminal(a.stage)) {
      this.deps.channel.close();
      return;
    }
    if (notify)
      try {
        this.control({ type: 'CANCEL', ...this.identity(a), keepPartial });
      } catch {}
    a.senderHasher?.destroy();
    a.receiverHasher?.destroy();
    a.cancelKeep = keepPartial;
    a.stage = 'cancelled';
    a.abort.abort();
    this.publish();
    this.changed();
    this.deps.channel.close();
    if (a.mode === 'receive' && (a.stored || a.storagePending) && this.deps.storage.interrupt) {
      a.interrupting = this.deps.storage.interrupt(a.id);
      await a.interrupting;
      a.block = undefined;
      this.setMemory('receive-block', 0);
      a.stored = !!(await this.deps.storage.get(a.id));
    }
    await this.cleanupCancelled(a);
  }
  private cleanupCancelled(a: Active): Promise<void> {
    if (!a.stored) return Promise.resolve();
    return (a.cleanup ??= (async () => {
      if (a.cancelKeep === false) await this.deps.storage.discard(a.id);
      else {
        await this.deps.storage.setStage(a.id, 'cancelled');
        await this.deps.storage.close(a.id);
      }
    })());
  }
  private async afterAbortedStorage(a: Active) {
    await a.interrupting?.catch(() => {});
    if (a.stored) {
      if (a.cancelKeep !== undefined) await this.cleanupCancelled(a);
      else await this.deps.storage.close(a.id).catch(() => {});
    }
  }
  private code(error: unknown) {
    const value = error instanceof Error ? error.message : '';
    return /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : 'TRANSFER_FAILED';
  }
  private fail(code: string, notify = true) {
    const a = this.active;
    if (this.disposed || (a && terminal(a.stage))) return;
    if (a) {
      a.senderHasher?.destroy();
      a.receiverHasher?.destroy();
      a.stage = 'failed';
      a.abort.abort();
      if (notify)
        try {
          this.control({ type: 'ERROR', ...this.identity(a), code });
        } catch {}
      this.publish();
      if (a.stored)
        void this.deps.storage
          .setStage(a.id, 'failed')
          .then(() => this.deps.storage.close(a.id))
          .catch(() => {});
    }
    this.lifetime.abort(new Error(code));
    this.changed();
    this.stopKeepalive();
    this.progressPublisher.stop();
    this.deps.channel.close();
  }
  private closed = () => {
    this.stopKeepalive();
    this.progressPublisher.stop();
    if (!this.protocolReady && !this.protocolUnavailable) {
      this.protocolUnavailable = true;
      this.clearProtocolTimers();
      this.deps.onProtocolUnavailable?.('PROTOCOL_UNSUPPORTED');
    }
    this.lifetime.abort(new Error('CHANNEL_CLOSED'));
    this.changed();
    const a = this.active;
    if (!a || terminal(a.stage)) return;
    a.senderHasher?.destroy();
    a.receiverHasher?.destroy();
    a.paused = true;
    a.stage = 'paused';
    a.abort.abort(new Error('CHANNEL_CLOSED'));
    this.publish();
    this.changed();
    if (a.stored) void this.deps.storage.close(a.id).catch(() => {});
  };
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.clearProtocolTimers();
    this.stopKeepalive();
    if (this.waiting) clearTimeout(this.waiting.timer);
    this.waiting = undefined;
    this.active?.senderHasher?.destroy();
    this.active?.receiverHasher?.destroy();
    this.active?.abort.abort(new Error('TRANSFER_DISPOSED'));
    this.lifetime.abort();
    this.changed();
    this.progressPublisher.stop();
    this.deps.channel.removeEventListener('message', this.message);
    this.deps.channel.removeEventListener('close', this.closed);
    this.deps.channel.removeEventListener('error', this.closed);
    if (this.active?.stored) void this.deps.storage.close(this.active.id).catch(() => {});
    this.permits.clear();
    this.used.clear();
    this.unsubscribeBuffer?.();
  }
}
export function createTransferController(deps: TransferDependencies): TransferController {
  return new Controller(deps);
}
