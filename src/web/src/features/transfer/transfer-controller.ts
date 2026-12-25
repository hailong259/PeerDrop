import { dispatchControlMessage } from './control-dispatch';
import { payloadCeiling } from './framing';
import { KeepaliveMonitor } from './keepalive';
import { ProgressPublisher } from './progress';
import { ProtocolHandshake } from './protocol-handshake';
import {
  encodeControlMessage,
  parseControl,
  type ControlMessage,
  type FileManifest,
  type ResumeAvailableEntry,
  type TransferProgress
} from './protocol-types';
import {
  BLOCK_BYTES,
  CONTROL_BYTES,
  CREDIT_BYTES,
  isUuid,
  utf8ByteLength
} from './protocol-validation';
import { acceptReceiveTransfer, handleBinaryFrame } from './receiver-pipeline';
import type { ControlEvent } from './resume';
import { ResumeNegotiation } from './resume-negotiation';
import { offerFile } from './sender-pipeline';
import type { TextMessage } from './text-protocol';
import {
  applyPauseState,
  cancelTransfer,
  disposeHashers,
  failTransfer,
  handleAbortedStorageCleanup,
  handleChannelClosed
} from './transfer-lifecycle';
import {
  createTransferMetrics,
  resetTimingMetrics,
  updateTransferMetrics
} from './transfer-metrics';
import { ProgressRateEstimator } from './transfer-state';
import {
  isInterruptedLeftover,
  isTerminalStage,
  RELAY_MAX_BYTES,
  type Active,
  type TransferContext,
  type TransferController,
  type TransferDependencies,
  type TransferMetrics
} from './transfer-types';
import type { TransferPermit } from '../pairing/session-types';
import type { TransferRecord } from '../storage/storage-types';
import type { BatchMessage } from './batch-types';

export {
  RELAY_MAX_BYTES,
  type TransferController,
  type TransferDependencies,
  type TransferMetrics
};

class Controller implements TransferController, TransferContext {
  private controlUnavailable = false;
  readonly metrics: TransferMetrics = createTransferMetrics();
  progress: TransferProgress | null = null;
  active?: Active;
  disposed = false;
  readonly changes = new EventTarget();
  readonly lifetime = new AbortController();

  private memory = new Map<string, number>();
  private chain = Promise.resolve();
  private chainDepth = 0;
  private queuedMessages = 0;
  private queuedBytes = 0;
  private unsubscribeBuffer?: () => void;
  private progressPublisher: ProgressPublisher;
  private rates = new ProgressRateEstimator();
  private keepalive: KeepaliveMonitor;
  private handshake: ProtocolHandshake;
  private negotiation: ResumeNegotiation;

  constructor(readonly deps: TransferDependencies) {
    if (!isUuid(deps.epoch)) throw new Error('EPOCH_INVALID');
    const initialMaxMessage = payloadCeiling(deps.maxMessageBytes ?? 0) + 64;
    this.keepalive = new KeepaliveMonitor({
      channel: deps.channel,
      isDisposed: () => this.disposed,
      sendPing: () => this.control({ type: 'PING', epoch: this.deps.epoch }),
      onTimeout: deps.onKeepaliveTimeout
    });
    this.handshake = new ProtocolHandshake({
      epoch: deps.epoch,
      initialMaxMessage,
      channel: deps.channel,
      changes: this.changes,
      sendControl: message => this.control(message),
      onActiveReady: () => this.keepalive.start(),
      onProtocolUnsupported: () => this.fail('PROTOCOL_UNSUPPORTED', false),
      onNotifyUnavailable: deps.onProtocolUnavailable
    });
    this.negotiation = new ResumeNegotiation(this);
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
    this.handshake.start();
  }

  get maxMessage() {
    return this.handshake.maxMessage;
  }

  get currentFile() {
    const file = this.active;
    const name = file?.manifest?.name ?? file?.file?.name;
    return file && name ? { transferId: file.id, name, direction: file.mode } : null;
  }

  get protocolMessageLimit() {
    return this.handshake.maxMessage;
  }

  enqueue(work: () => Promise<void>) {
    const activeAtStart = this.active;
    this.chainDepth++;
    this.chain = this.chain
      .then(work)
      .catch(error => this.failQueued(activeAtStart, error))
      .finally(() => {
        this.chainDepth--;
      });
  }

  private failQueued(activeAtStart: Active | undefined, error: unknown) {
    if (this.disposed || this.lifetime.signal.aborted) return;
    if (activeAtStart && (activeAtStart.abort.signal.aborted || this.active !== activeAtStart)) {
      return;
    }
    if (!activeAtStart && this.active?.abort.signal.aborted) return;
    this.fail(this.code(error));
  }

  ensureAuthority() {
    if (!(this.deps.canAuthorize?.() ?? !this.controlUnavailable))
      throw new Error('CONTROL_UNAVAILABLE');
  }

  requestResume(record: TransferRecord) {
    return this.negotiation.requestResume(record);
  }

  resume(file: File, record: TransferRecord) {
    return this.negotiation.resume(file, record);
  }

  handleControlEvent(event: ControlEvent) {
    if (event.sessionId !== this.deps.authorization.sessionId) return;
    if (event.type === 'user-closed') {
      void cancelTransfer(this, true, true).catch(() => {});
      return;
    }
    this.controlUnavailable = true;
  }

  waitForProtocol(signal: AbortSignal = this.lifetime.signal) {
    return this.handshake.waitForReady(signal);
  }

  sendBatch(message: BatchMessage) {
    if (!this.handshake.canCommunicate || message.epoch !== this.deps.epoch)
      throw new Error('PROTOCOL_REQUIRED');
    this.control(message);
  }

  sendText(message: TextMessage) {
    if (!this.handshake.canCommunicate || message.epoch !== this.deps.epoch)
      throw new Error('PROTOCOL_REQUIRED');
    this.control(message);
  }

  sendResumeAvailable(files: ResumeAvailableEntry[]) {
    if (
      this.disposed ||
      this.handshake.protocolUnavailable ||
      !this.handshake.canCommunicate ||
      this.deps.channel.readyState !== 'open' ||
      files.length === 0
    )
      return;
    const budget = Math.min(CONTROL_BYTES, this.maxMessage);
    const packed: ResumeAvailableEntry[] = [];
    for (const entry of files.slice(0, 16)) {
      const candidate = [...packed, entry];
      const bytes = utf8ByteLength(
        JSON.stringify({ type: 'RESUME_AVAILABLE', epoch: this.deps.epoch, files: candidate })
      );
      if (bytes > budget) break;
      packed.push(entry);
    }
    if (packed.length === 0) return;
    this.control({ type: 'RESUME_AVAILABLE', epoch: this.deps.epoch, files: packed });
  }

  offer(file: File, transferId = crypto.randomUUID()) {
    return offerFile(this, file, transferId, (permit, id) =>
      this.negotiation.validPermit(permit, id, true)
    );
  }

  onPermit(permit: TransferPermit) {
    this.negotiation.onPermit(permit);
  }

  accept(id: string) {
    return acceptReceiveTransfer(this, id, (rejectId, code) => this.reject(rejectId, code));
  }

  reject(id: string, code = 'USER_REJECTED') {
    const a = this.active;
    if (!a || a.id !== id || (a.mode !== 'receive' && !a.resuming) || a.accepted) return;
    this.control({ type: 'FILE_REJECT', ...this.identity(a), code });
    a.stage = 'cancelled';
    a.abort.abort();
    disposeHashers(a);
    if (a.liveExport) {
      const live = a.liveExport;
      a.liveExport = undefined;
      a.liveExportBytes = 0;
      this.setMemory('live-export', 0);
      void live.abort().catch(() => {});
    }
    this.publish();
    if (a.stored) void this.deps.storage.close(a.id).catch(() => {});
  }

  setMemory(key: string, bytes: number) {
    const prev = this.memory.get(key) ?? 0;
    this.memory.set(key, bytes);
    this.metrics.engineBufferBytes = Math.max(0, this.metrics.engineBufferBytes + (bytes - prev));
    this.metrics.maxEngineBufferBytes = Math.max(
      this.metrics.maxEngineBufferBytes,
      this.metrics.engineBufferBytes
    );
  }

  changed() {
    this.changes.dispatchEvent(new Event('change'));
  }

  publish() {
    const a = this.active;
    if (!a) return;
    this.metrics.outstandingBytes = a.mode === 'send' ? a.queued - a.durable : 0;
    this.metrics.maxOutstandingBytes = Math.max(
      this.metrics.maxOutstandingBytes,
      this.metrics.outstandingBytes
    );
    updateTransferMetrics(this.metrics, a);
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

  control(value: ControlMessage) {
    if (this.disposed || this.deps.channel.readyState !== 'open') throw new Error('CHANNEL_CLOSED');
    const { json, byteLength } = encodeControlMessage(value, this.maxMessage);
    this.setMemory('encoded-control', byteLength);
    try {
      this.deps.channel.send(json);
    } finally {
      this.setMemory('encoded-control', 0);
    }
  }

  identity(a: Active) {
    return { epoch: this.deps.epoch, transferId: a.id };
  }

  current(a: Active) {
    a.abort.signal.throwIfAborted();
    if (this.active !== a || this.disposed) throw new Error('TRANSFER_REPLACED');
  }

  busy() {
    const a = this.active;
    return (
      this.negotiation.hasWaiting || (!!a && !isTerminalStage(a.stage) && !isInterruptedLeftover(a))
    );
  }

  newActive(id: string, mode: 'send' | 'receive', manifest?: FileManifest): Active {
    this.active?.abort.abort();
    if (this.active) disposeHashers(this.active);
    if (this.active && !isTerminalStage(this.active.stage) && this.active.liveExport) {
      const stale = this.active.liveExport;
      this.active.liveExport = undefined;
      void stale.abort().catch(() => {});
    }
    for (const key of [
      'live-export',
      'send-read',
      'send-block',
      'receive-block',
      'receive-hash',
      'pending-commit',
      'hash-read',
      'send-hash'
    ]) {
      this.setMemory(key, 0);
    }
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
      liveExportBytes: 0,
      receiverHasher: undefined
    };
    resetTimingMetrics(this.metrics);
    this.active = active;
    this.publish();
    return active;
  }

  pause() {
    const a = this.active;
    if (!a || !a.accepted || isTerminalStage(a.stage)) return;
    applyPauseState(this, a, true);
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
    applyPauseState(this, a, false);
    this.control({ type: 'PAUSE', ...this.identity(a), paused: false });
  }

  async cancel(keepPartial: boolean) {
    await cancelTransfer(this, keepPartial, true);
  }

  probeLiveness(timeoutMs = 1500) {
    return this.keepalive.probe(timeoutMs);
  }

  code(error: unknown) {
    const value = error instanceof Error ? error.message : '';
    return /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : 'TRANSFER_FAILED';
  }

  fail(code: string, notify = true) {
    failTransfer(
      this,
      { keepalive: this.keepalive, progressPublisher: this.progressPublisher },
      code,
      notify
    );
  }

  afterAbortedStorage(a: Active) {
    return handleAbortedStorageCleanup(this, a);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const active = this.active;
    // Disposal without a user cancel is an interruption: keep a stored receive resumable by
    // journaling `paused`, as pauseActive does. Skip when pauseActive already ran, and never
    // overwrite `verifying`, which may already be journaled as `verified`.
    const persistPaused =
      !!active?.stored &&
      active.mode === 'receive' &&
      !isTerminalStage(active.stage) &&
      active.stage !== 'verifying' &&
      !(active.stage === 'paused' && active.abort.signal.aborted);
    this.handshake.clearTimers();
    this.keepalive.stop();
    this.negotiation.dispose();
    if (this.active) disposeHashers(this.active);
    if (this.active && !isTerminalStage(this.active.stage) && this.active.liveExport) {
      const stale = this.active.liveExport;
      this.active.liveExport = undefined;
      void stale.abort().catch(() => {});
    }
    this.active?.abort.abort(new Error('TRANSFER_DISPOSED'));
    this.lifetime.abort();
    this.changed();
    this.progressPublisher.stop();
    this.deps.channel.removeEventListener('message', this.message);
    this.deps.channel.removeEventListener('close', this.closed);
    this.deps.channel.removeEventListener('error', this.closed);
    if (active?.stored) {
      const { storage } = this.deps;
      void (persistPaused ? storage.setStage(active.id, 'paused') : Promise.resolve())
        .catch(() => {})
        .then(() => storage.close(active.id))
        .catch(() => {});
    }
    this.unsubscribeBuffer?.();
  }

  private message = (event: MessageEvent) => {
    if (this.disposed) return;
    const value: unknown = event.data;
    const length =
      typeof value === 'string'
        ? value.length > CONTROL_BYTES
          ? Infinity
          : utf8ByteLength(value)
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
        this.keepalive.recordInbound();
        if (this.handshake.canCommunicate && (parsed.type === 'PING' || parsed.type === 'PONG')) {
          if (parsed.type === 'PING') {
            try {
              this.control({ type: 'PONG', epoch: this.deps.epoch });
            } catch {}
          }
          return;
        }
      }
      const a = this.active;
      // File control must remain responsive while a worker write/flush is
      // awaiting completion. It never advances bytes or durable credit.
      if (
        a &&
        !isTerminalStage(a.stage) &&
        parsed.epoch === this.deps.epoch &&
        'transferId' in parsed &&
        parsed.transferId === a.id
      ) {
        if (parsed.type === 'PAUSE' && a.accepted) {
          applyPauseState(this, a, parsed.paused);
          return;
        }
        if (parsed.type === 'CANCEL') {
          void cancelTransfer(this, parsed.keepPartial, false).catch(() => {});
          return;
        }
      }
    } else {
      this.keepalive.recordInbound();
    }
    if (!parsed && this.chainDepth === 0) {
      try {
        this.setMemory('inbound-message', length);
        try {
          handleBinaryFrame(this, value as ArrayBuffer);
        } finally {
          this.setMemory('inbound-message', 0);
        }
      } catch (error) {
        this.fail(this.code(error));
      }
      return;
    }
    this.queuedMessages++;
    this.queuedBytes += length;
    this.setMemory('queue', this.queuedBytes);
    this.chainDepth++;
    let activeAtDispatch = this.active;
    this.chain = this.chain
      .then(async () => {
        this.queuedMessages--;
        this.queuedBytes -= length;
        this.setMemory('queue', this.queuedBytes);
        if (this.disposed) return;
        activeAtDispatch = this.active;
        this.setMemory('inbound-message', length);
        try {
          if (parsed) await dispatchControlMessage(this, this.handshake, this.negotiation, parsed);
          else handleBinaryFrame(this, value as ArrayBuffer);
        } finally {
          this.setMemory('inbound-message', 0);
        }
      })
      .catch(error => this.failQueued(activeAtDispatch, error))
      .finally(() => {
        this.chainDepth--;
      });
  };

  private closed = () => {
    handleChannelClosed(this, {
      keepalive: this.keepalive,
      handshake: this.handshake,
      progressPublisher: this.progressPublisher
    });
  };
}

export function createTransferController(deps: TransferDependencies): TransferController {
  return new Controller(deps);
}
