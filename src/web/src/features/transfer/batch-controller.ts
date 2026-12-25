import type { BatchOfferPermit } from '../pairing/session-types';
import { BatchPermitCache, validBatchPermit, type PermitIdentity } from './batch-permits';
import {
  BATCH_AUTHORITY_GRACE_MS,
  BATCH_CONSENT_MS,
  BATCH_MAX_FILES,
  type BatchEntry,
  type BatchMessage,
  type BatchSnapshot
} from './batch-types';
import { MultipartOfferAssembler, sendBatchOfferPayload } from './multipart-offer';
import type { TransferProgress } from './protocol-types';
import type { TransferRecord } from '../storage/storage-types';

type Offer = Extract<BatchMessage, { type: 'BATCH_OFFER' }>;
type Timer = ReturnType<typeof setTimeout>;
interface Batch {
  view: BatchSnapshot;
  files: readonly File[];
  directory?: FileSystemDirectoryHandle;
  deadline?: number;
  timer?: Timer;
  announced: boolean;
  permitId?: string;
  pendingAccept?: boolean;
  holdQueue?: boolean;
  saving?: AbortController;
}

interface BatchFilePort {
  start: (file: File, transferId: string) => Promise<void>;
  cancel: (transferId: string, keepPartial: boolean) => Promise<void>;
  save: (
    transferId: string,
    directory: FileSystemDirectoryHandle | undefined,
    signal: AbortSignal
  ) => Promise<string>;
  requestResume: (record: TransferRecord) => Promise<void>;
}

import { RELAY_MAX_BYTES } from './transfer-controller';
import { filterZeroByteCloudFiles } from './file-preflight';

export interface BatchDependencies {
  epoch: string;
  identity: PermitIdentity & { role: 'owner' | 'guest' };
  send: (message: BatchMessage) => void;
  maxMessageBytes: () => number;
  waitForProtocol: () => Promise<void>;
  canAuthorize: () => boolean;
  authorizeBatchOffer: (batchId: string) => Promise<BatchOfferPermit>;
  canChooseDirectory: () => boolean;
  chooseDirectory: () => Promise<FileSystemDirectoryHandle | null>;
  onState?: (snapshot: BatchSnapshot) => void;
  onResumeSaveError?: (code: string) => void;
  onResumeSaved?: (transferId: string) => void;
  onContinueInterrupted?: (transferId: string) => void | Promise<void>;
  getRoute?: () => 'LAN' | 'P2P' | 'TURN';
  allowMobileFallback?: boolean;
  file?: BatchFilePort;
  now?: () => number;
  id?: () => string;
}

async function resolveWritableDirectory(
  candidate: FileSystemDirectoryHandle | null | undefined
): Promise<FileSystemDirectoryHandle | null> {
  if (!candidate) return null;
  const query = Reflect.get(candidate, 'queryPermission') as
    ((opts: { mode: 'readwrite' }) => Promise<PermissionState>) | undefined;
  try {
    if (!query || (await query.call(candidate, { mode: 'readwrite' })) === 'granted') {
      return candidate;
    }
  } catch {}
  return null;
}

function failureCode(error: unknown, fallback: string) {
  if ((error as Error)?.name === 'NotAllowedError') return 'DIRECTORY_PERMISSION_DENIED';
  const code = (error as Error)?.message ?? '';
  if (/^[A-Z][A-Z0-9_]{0,63}$/.test(code)) return code;
  const match = code.match(/\b([A-Z][A-Z0-9_]{2,63})\b/);
  if (match && match[1] && match[1] !== 'ERROR' && match[1] !== 'HUBEXCEPTION') return match[1];
  return fallback;
}

const BATCH_PROGRESS_COALESCE_MS = 200;

export class BatchController {
  private batch?: Batch;
  private closed = false;
  private readonly permits: BatchPermitCache;
  private readonly now: () => number;
  private readonly id: () => string;
  private pendingPermit?: { offer: Offer; timer: Timer };
  private authorityTimer?: Timer;
  private authorityWaiter?: (authorized: boolean) => void;
  private progressPublishTimer?: Timer;
  private lastProgressPublishAt?: number;
  private resume?: {
    id: string;
    directory?: FileSystemDirectoryHandle;
    mobileFallback?: boolean;
    saving?: AbortController;
  };
  private readonly multipart = new MultipartOfferAssembler();
  private isPausedState = false;
  private pendingExports = 0;
  snapshot: BatchSnapshot | null = null;

  get isPaused(): boolean {
    return this.isPausedState;
  }

  constructor(private readonly deps: BatchDependencies) {
    this.now = deps.now ?? Date.now;
    this.id = deps.id ?? (() => crypto.randomUUID());
    this.permits = new BatchPermitCache(deps.identity, this.now);
  }

  async offer(files: readonly File[]): Promise<void> {
    this.requireAuthority();
    if (this.closed || this.busy() || this.resume) throw new Error('BATCH_BUSY');
    const { valid } = filterZeroByteCloudFiles(files);
    if (valid.length < 1) throw new Error('BATCH_NO_VALID_FILES');
    files = valid;
    if (files.length > BATCH_MAX_FILES) throw new Error('BATCH_FILE_LIMIT');
    const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
    if (this.deps.getRoute?.() === 'TURN' && totalBytes > RELAY_MAX_BYTES)
      throw new Error('RELAY_LIMIT_EXCEEDED');
    const batchId = this.id();
    const entries = files.map(file => ({
      transferId: this.id(),
      name: file.name,
      size: file.size,
      stage: 'queued' as const
    }));
    const batch: Batch = {
      view: { batchId, direction: 'send', stage: 'authorizing', currentIndex: 0, entries },
      files: [...files],
      announced: false
    };
    this.batch = batch;
    this.isPausedState = false;
    this.publish(batch);
    try {
      await this.deps.waitForProtocol();
      if (!this.current(batch, 'authorizing')) return;
      this.requireAuthority();
      const metadata = entries.map(({ transferId, name, size }) => ({ transferId, name, size }));
      const permit = await this.deps.authorizeBatchOffer(batchId);
      if (!this.current(batch, 'authorizing')) return;
      this.requireAuthority();
      if (!validBatchPermit(permit, this.deps.identity, batchId, true, this.now()))
        throw new Error('PERMIT_INVALID');
      batch.permitId = permit.permitId;
      sendBatchOfferPayload({
        epoch: this.deps.epoch,
        batchId,
        permitId: permit.permitId,
        entries: metadata,
        totalBytes,
        maxMessageBytes: this.deps.maxMessageBytes(),
        send: this.deps.send
      });
      batch.announced = true;
      this.waitForConsent(batch);
    } catch (error) {
      if (this.current(batch, 'authorizing'))
        this.finish(batch, 'rejected', failureCode(error, 'BATCH_OFFER_FAILED'));
      throw error;
    }
  }

  onPermit(permit: BatchOfferPermit): void {
    if (this.closed || !this.permits.put(permit)) return;
    const pending = this.pendingPermit;
    if (!pending || pending.offer.permitId !== permit.permitId) return;
    this.clearPendingPermit();
    this.receiveOffer(pending.offer);
  }

  onControl(message: BatchMessage): void {
    if (this.closed || message.epoch !== this.deps.epoch) return;
    if (message.type === 'BATCH_OFFER_START') {
      this.multipart.handleStart(message);
      return;
    }
    if (message.type === 'BATCH_OFFER_PART') {
      this.multipart.handlePart(message);
      return;
    }
    if (message.type === 'BATCH_OFFER_COMMIT') {
      const assembled = this.multipart.handleCommit(message);
      if (assembled) this.receiveOffer(assembled);
      return;
    }
    if (message.type === 'BATCH_OFFER') {
      this.receiveOffer(message);
      return;
    }
    const pending = this.pendingPermit;
    if (message.type === 'BATCH_CANCEL' && pending?.offer.batchId === message.batchId) {
      this.permits.revoke(pending.offer.permitId);
      this.clearPendingPermit();
    }
    const batch = this.batch;
    if (!batch) {
      if (
        message.type === 'BATCH_STOP' &&
        (message.code === 'DISK_BUSY' || message.reason === 'DISK_BUSY')
      ) {
        this.isPausedState = true;
      } else if (message.type === 'BATCH_CONTINUE') {
        this.isPausedState = false;
      }
      return;
    }
    if (message.batchId !== batch.view.batchId || !this.busy()) return;
    const matchesIndex = (index?: number) =>
      index === undefined || index === batch.view.currentIndex;
    if (
      message.type === 'BATCH_STOP' &&
      (message.code === 'DISK_BUSY' || message.reason === 'DISK_BUSY') &&
      matchesIndex(message.index)
    ) {
      this.isPausedState = true;
    }
    if (message.type === 'BATCH_CONTINUE' && matchesIndex(message.index)) {
      this.isPausedState = false;
    }
    if (message.type === 'BATCH_CANCEL') {
      this.finish(batch, 'cancelled', 'PEER_CANCELLED');
      void this.cancelCurrentFile(batch, true).catch(() => {});
      return;
    }
    if (batch.view.direction === 'send' && batch.view.stage === 'awaiting-consent') {
      if (message.type === 'BATCH_REJECT') {
        this.finish(batch, 'rejected', message.code);
        return;
      }
      if (message.type === 'BATCH_ACCEPT') {
        if (batch.deadline !== undefined && this.now() >= batch.deadline) {
          this.expire(batch);
          return;
        }
        if (this.deps.canAuthorize()) {
          this.startAcceptedSend(batch);
        } else {
          batch.pendingAccept = true;
          if (this.authorityTimer === undefined) this.handleAuthorityChange();
        }
      }
    }
    if (message.type === 'BATCH_FILE_SAVED' && batch.view.direction === 'send') {
      const entry = batch.view.entries[batch.view.currentIndex];
      if (message.index === batch.view.currentIndex && entry?.transferId === message.transferId) {
        if (message.holdQueue) batch.holdQueue = true;
        if (entry.progress?.stage === 'verified' || entry.progress?.stage === 'saved') {
          this.advance(batch);
        } else {
          entry.remoteSaved = true;
        }
      }
    }
    if (message.type === 'BATCH_STOP' && matchesIndex(message.index))
      this.stop(batch, message.code ?? message.reason ?? 'DISK_BUSY', false);
    if (message.type === 'BATCH_CONTINUE') {
      if (batch.view.direction === 'send' && matchesIndex(message.index)) {
        if (batch.view.stage === 'stopped' && batch.view.reason === 'DISK_BUSY') {
          batch.holdQueue = false;
          batch.view.stage = 'transferring';
          delete batch.view.reason;
          const currentEntry = batch.view.entries[batch.view.currentIndex];
          if (
            currentEntry?.stage === 'failed' &&
            (!currentEntry.progress || currentEntry.progress.durableOffset === 0)
          ) {
            currentEntry.stage = 'queued';
          }
          this.publish(batch);
          this.startNext(batch);
        } else if (batch.view.stage === 'transferring') {
          this.startNext(batch);
        }
      }
      if (
        batch.view.direction === 'receive' &&
        batch.view.stage === 'stopped' &&
        (message.index === undefined || message.index === batch.view.currentIndex) &&
        (batch.directory || (this.deps.allowMobileFallback && !this.deps.canChooseDirectory())) &&
        this.deps.canAuthorize()
      ) {
        batch.holdQueue = false;
        batch.view.stage = 'transferring';
        delete batch.view.reason;
        this.publish(batch);
        const currentEntry = batch.view.entries[batch.view.currentIndex];
        if (
          currentEntry?.progress &&
          currentEntry.progress.durableOffset > 0 &&
          currentEntry.progress.stage !== 'verified'
        ) {
          try {
            void Promise.resolve(this.deps.onContinueInterrupted?.(currentEntry.transferId)).catch(
              error => {
                if (
                  this.current(batch, 'transferring') &&
                  batch.view.entries[batch.view.currentIndex]?.transferId ===
                    currentEntry.transferId
                ) {
                  this.stop(batch, failureCode(error, 'RESUME_FAILED'));
                }
              }
            );
          } catch (error) {
            if (
              this.current(batch, 'transferring') &&
              batch.view.entries[batch.view.currentIndex]?.transferId === currentEntry.transferId
            ) {
              this.stop(batch, failureCode(error, 'RESUME_FAILED'));
            }
          }
        }
      }
    }
    if (
      message.type === 'BATCH_DONE' &&
      batch.view.direction === 'receive' &&
      batch.view.currentIndex === batch.view.entries.length
    )
      this.finish(batch, 'done');
    if (message.type === 'BATCH_RESUME' && batch.view.direction === 'send') {
      for (const idx of message.completedIndices) {
        if (batch.view.entries[idx]) {
          batch.view.entries[idx].stage = 'saved';
        }
      }
      let nextIndex = message.nextIndex ?? 0;
      while (
        nextIndex < batch.view.entries.length &&
        message.completedIndices.includes(nextIndex)
      ) {
        nextIndex++;
      }
      batch.view.currentIndex = nextIndex;
      batch.view.stage = 'transferring';
      delete batch.view.reason;
      this.publish(batch);
      this.startNext(batch);
    }
  }

  resumeBatch(batchId: string, completedIndices: number[], nextIndex?: number): void {
    this.deps.send({
      type: 'BATCH_RESUME',
      epoch: this.deps.epoch,
      batchId,
      completedIndices,
      nextIndex
    });
  }

  onMessage(message: BatchMessage): void {
    this.onControl(message);
  }

  notifyPendingExports(count: number): void {
    this.pendingExports = count;
    if (!this.batch) return;
    if (this.pendingExports > 3) {
      this.bestEffort({
        type: 'BATCH_STOP',
        epoch: this.deps.epoch,
        batchId: this.batch.view.batchId,
        code: 'DISK_BUSY'
      });
    } else {
      this.bestEffort({
        type: 'BATCH_CONTINUE',
        epoch: this.deps.epoch,
        batchId: this.batch.view.batchId
      });
    }
  }

  private receiveOffer(offer: Offer): void {
    if (!this.deps.canAuthorize()) {
      this.rejectMessage(offer.batchId, 'CONTROL_UNAVAILABLE');
      return;
    }
    if (this.resume) {
      this.rejectMessage(offer.batchId, 'BATCH_BUSY');
      return;
    }
    if (this.batch?.view.batchId === offer.batchId) return;
    if (!this.permits.consume(offer.permitId, offer.batchId)) {
      if (this.pendingPermit) {
        if (this.pendingPermit.offer.permitId !== offer.permitId)
          this.rejectMessage(offer.batchId, 'PERMIT_MISSING');
        return;
      }
      this.pendingPermit = {
        offer,
        timer: setTimeout(() => {
          this.pendingPermit = undefined;
          this.rejectMessage(offer.batchId, 'PERMIT_MISSING');
        }, 3000)
      };
      return;
    }
    const current = this.batch;
    if (current && this.busy()) {
      const crossed =
        current.view.direction === 'send' &&
        ['authorizing', 'awaiting-consent'].includes(current.view.stage);
      if (!crossed || this.deps.identity.role === 'owner') {
        this.rejectMessage(offer.batchId, 'BATCH_BUSY');
        return;
      }
      if (current.announced)
        this.bestEffort({
          type: 'BATCH_CANCEL',
          epoch: this.deps.epoch,
          batchId: current.view.batchId
        });
      this.finish(current, 'cancelled', 'SIMULTANEOUS_OFFER');
    }
    const batch: Batch = {
      view: {
        batchId: offer.batchId,
        direction: 'receive',
        stage: 'awaiting-consent',
        currentIndex: 0,
        entries: offer.entries.map(entry => ({ ...entry, stage: 'queued' }))
      },
      files: [],
      announced: true,
      permitId: offer.permitId
    };
    this.batch = batch;
    this.isPausedState = false;
    this.waitForConsent(batch);
  }

  async accept(): Promise<void> {
    const batch = this.batch;
    if (!batch || batch.view.direction !== 'receive' || batch.view.stage !== 'awaiting-consent')
      return;
    if (!this.deps.canChooseDirectory()) {
      if (!this.deps.allowMobileFallback) throw new Error('DIRECTORY_PICKER_UNSUPPORTED');
      if (!(await this.ensureAcceptAuthority(batch, 'awaiting-consent'))) return;
      this.clearAuthorityGrace();
      this.clearTimer(batch);
      this.deps.send({ type: 'BATCH_ACCEPT', epoch: this.deps.epoch, batchId: batch.view.batchId });
      batch.view.folderName = 'Browser storage (OPFS)';
      batch.view.stage = 'transferring';
      this.publish(batch);
      return;
    }
    batch.view.stage = 'choosing-directory';
    this.clearAuthorityGrace();
    delete batch.view.reason;
    this.publish(batch);
    try {
      const directory = await this.deps.chooseDirectory();
      if (!this.current(batch, 'choosing-directory')) return;
      if (batch.deadline !== undefined && this.now() >= batch.deadline) {
        this.expire(batch);
        return;
      }
      if (!directory) {
        batch.view.stage = 'awaiting-consent';
        this.publish(batch);
        if (!this.deps.canAuthorize()) this.handleAuthorityChange();
        return;
      }
      if (!(await this.ensureAcceptAuthority(batch, 'choosing-directory'))) return;
      this.clearAuthorityGrace();
      this.deps.send({ type: 'BATCH_ACCEPT', epoch: this.deps.epoch, batchId: batch.view.batchId });
      this.clearTimer(batch);
      batch.directory = directory;
      batch.view.folderName = directory.name;
      batch.view.stage = 'transferring';
      this.publish(batch);
    } catch (error) {
      if (!this.current(batch, 'choosing-directory')) return;
      batch.view.stage = 'awaiting-consent';
      batch.view.reason = failureCode(error, 'DIRECTORY_PICK_FAILED');
      this.publish(batch);
      if (!this.deps.canAuthorize()) this.handleAuthorityChange();
      throw error;
    }
  }

  reject(): void {
    const batch = this.batch;
    if (
      !batch ||
      batch.view.direction !== 'receive' ||
      !['awaiting-consent', 'choosing-directory'].includes(batch.view.stage)
    )
      return;
    this.rejectMessage(batch.view.batchId, 'USER_REJECTED');
    this.finish(batch, 'rejected', 'USER_REJECTED');
  }

  async cancel(keepPartial: boolean): Promise<void> {
    const batch = this.batch;
    if (!batch || !this.busy()) return;
    const announced = batch.announced;
    const batchId = batch.view.batchId;
    this.finish(batch, 'cancelled', 'USER_CANCELLED');
    if (announced) this.bestEffort({ type: 'BATCH_CANCEL', epoch: this.deps.epoch, batchId });
    await this.cancelCurrentFile(batch, keepPartial);
  }

  private async cancelCurrentFile(batch: Batch, keepPartial: boolean) {
    const id = batch.view.entries[batch.view.currentIndex]?.transferId;
    if (id) await this.deps.file?.cancel(id, keepPartial);
  }

  allowsFile(entry: BatchEntry): boolean {
    const batch = this.batch;
    if (
      !batch ||
      batch.view.direction !== 'receive' ||
      batch.view.stage !== 'transferring' ||
      (!batch.directory && (!this.deps.allowMobileFallback || this.deps.canChooseDirectory())) ||
      !this.deps.canAuthorize()
    )
      return false;
    const expected = batch.view.entries[batch.view.currentIndex];
    return (
      !!expected &&
      entry.transferId === expected.transferId &&
      entry.name === expected.name &&
      entry.size === expected.size
    );
  }
  activeBatchPermitIdFor(transferId: string): string | undefined {
    const batch = this.batch;
    if (
      !batch ||
      !batch.permitId ||
      batch.view.direction !== 'send' ||
      batch.view.stage !== 'transferring' ||
      !this.deps.canAuthorize()
    )
      return undefined;
    const expected = batch.view.entries[batch.view.currentIndex];
    return expected?.transferId === transferId ? batch.permitId : undefined;
  }
  allowsBatchFile(entry: BatchEntry, permitId: string): boolean {
    return !!permitId && this.batch?.permitId === permitId && this.allowsFile(entry);
  }
  receiveDirectoryFor(entry: BatchEntry): FileSystemDirectoryHandle | undefined {
    return this.allowsFile(entry) ? this.batch?.directory : undefined;
  }
  get currentDirectory(): FileSystemDirectoryHandle | undefined {
    return this.resume && !this.busy()
      ? this.resume.directory
      : (this.batch?.directory ?? this.resume?.directory);
  }
  resumeDirectoryFor(transferId: string): FileSystemDirectoryHandle | undefined {
    if (this.resume?.id === transferId) {
      return this.resume.directory ?? (this.busy() ? this.batch?.directory : undefined);
    }
    return undefined;
  }
  getFile(transferId: string): File | undefined {
    if (!this.batch) return undefined;
    const index = this.batch.view.entries.findIndex(entry => entry.transferId === transferId);
    return index >= 0 ? this.batch.files[index] : undefined;
  }

  onFileProgress(progress: TransferProgress): void {
    const resume = this.resume;
    if (resume?.id === progress.transferId && (resume.directory || resume.mobileFallback)) {
      if (progress.stage === 'verified' && !resume.saving) void this.saveResumed(resume);
      else if (progress.stage === 'failed' || progress.stage === 'cancelled')
        this.resume = undefined;
      return;
    }
    const batch = this.batch;
    if (!batch || !this.busy()) return;
    const entry = batch.view.entries[batch.view.currentIndex];
    if (!entry || entry.transferId !== progress.transferId) return;
    const prevEntryStage = entry.stage;
    const prevProgressStage = entry.progress?.stage;
    entry.progress = { ...progress };
    if (progress.stage === 'failed' || progress.stage === 'cancelled') {
      this.stop(batch, 'FILE_INTERRUPTED');
      return;
    }
    if (progress.stage === 'verified') {
      if (entry.stage !== 'saving') entry.stage = 'verified';
      this.publish(batch);
      if (batch.view.direction === 'receive' && !batch.saving) void this.saveCurrent(batch);
      if (batch.view.direction === 'send' && entry.remoteSaved) {
        this.advance(batch);
      }
      return;
    }
    if (progress.stage !== 'idle') entry.stage = 'transferring';
    if (prevEntryStage !== entry.stage || prevProgressStage !== progress.stage) {
      this.publish(batch);
    } else {
      this.scheduleProgressPublish(batch);
    }
  }

  private startNext(batch: Batch) {
    if (this.isPausedState) return;
    if (!this.current(batch, 'transferring') || batch.view.direction !== 'send' || !this.deps.file)
      return;
    const index = batch.view.currentIndex;
    const entry = batch.view.entries[index],
      file = batch.files[index];
    if (!entry || !file || entry.stage !== 'queued') return;
    if (!this.deps.canAuthorize()) {
      this.stop(batch, 'CONTROL_UNAVAILABLE');
      return;
    }
    entry.stage = 'transferring';
    this.publish(batch);
    void this.deps.file.start(file, entry.transferId).catch(error => {
      if (this.current(batch, 'transferring') && batch.view.currentIndex === index)
        this.stop(batch, failureCode(error, 'FILE_START_FAILED'));
    });
  }

  private async saveCurrent(batch: Batch) {
    if (!this.deps.file || batch.saving) return;
    const index = batch.view.currentIndex,
      entry = batch.view.entries[index];
    if (!entry || entry.progress?.stage !== 'verified') return;
    const abort = new AbortController();
    batch.saving = abort;
    entry.stage = 'saving';
    this.publish(batch);
    try {
      const name = await this.deps.file.save(entry.transferId, batch.directory, abort.signal);
      if (
        abort.signal.aborted ||
        this.batch !== batch ||
        this.closed ||
        batch.view.currentIndex !== index
      )
        return;
      entry.savedFileName = name || entry.name;
    } catch (error) {
      if (!abort.signal.aborted && this.batch === batch && !this.closed) {
        entry.stage = 'verified';
        this.stop(batch, failureCode(error, 'EXPORT_FAILED'));
      }
      return;
    } finally {
      if (batch.saving === abort) batch.saving = undefined;
    }
    const sent = this.bestEffort({
      type: 'BATCH_FILE_SAVED',
      epoch: this.deps.epoch,
      batchId: batch.view.batchId,
      index,
      transferId: entry.transferId,
      ...(batch.holdQueue || !this.deps.canAuthorize() ? { holdQueue: true as const } : {})
    });
    this.advance(batch, sent ? undefined : 'CHANNEL_CLOSED');
  }

  private advance(batch: Batch, reason?: string) {
    const entry = batch.view.entries[batch.view.currentIndex];
    if (entry) entry.stage = 'saved';
    batch.view.currentIndex++;
    if (batch.view.currentIndex === batch.view.entries.length) {
      if (batch.view.direction === 'send')
        this.bestEffort({
          type: 'BATCH_DONE',
          epoch: this.deps.epoch,
          batchId: batch.view.batchId
        });
      this.finish(batch, 'done');
      return;
    }
    if (reason || batch.holdQueue || !this.deps.canAuthorize()) {
      this.stop(batch, reason ?? 'CONTROL_UNAVAILABLE', !reason);
      return;
    }
    this.publish(batch);
    this.startNext(batch);
  }

  private stop(batch: Batch, reason: string, notify = true) {
    if (this.closed || this.batch !== batch || !this.busy()) return;
    const repeated = batch.view.stage === 'stopped' && batch.view.reason === reason;
    batch.view.stage = 'stopped';
    batch.view.reason = reason;
    const entry = batch.view.entries[batch.view.currentIndex];
    if (entry && entry.stage === 'transferring' && reason !== 'CONTROL_UNAVAILABLE')
      entry.stage = 'failed';
    if (notify && !repeated && entry)
      this.bestEffort({
        type: 'BATCH_STOP',
        epoch: this.deps.epoch,
        batchId: batch.view.batchId,
        index: batch.view.currentIndex,
        code: reason
      });
    this.publish(batch);
  }

  handleAuthorityChange() {
    if (this.deps.canAuthorize()) {
      this.clearAuthorityGrace();
      this.resolveAuthorityWaiter(true);
      const batch = this.batch;
      if (
        batch?.view.direction === 'send' &&
        batch.view.stage === 'awaiting-consent' &&
        batch.pendingAccept
      ) {
        if (batch.deadline !== undefined && this.now() >= batch.deadline) {
          this.expire(batch);
          return;
        }
        this.startAcceptedSend(batch);
      }
      return;
    }
    this.clearPendingPermit();
    this.multipart.reset();
    this.permits.clear();
    const batch = this.batch;
    if (!batch || !this.busy()) return;
    if (batch.view.stage === 'choosing-directory') {
      this.clearAuthorityGrace();
      return;
    }
    if (batch.view.stage === 'awaiting-consent') {
      if (this.authorityTimer === undefined) {
        this.authorityTimer = setTimeout(() => {
          this.authorityTimer = undefined;
          if (
            this.closed ||
            this.batch !== batch ||
            batch.view.stage !== 'awaiting-consent' ||
            this.deps.canAuthorize()
          )
            return;
          this.rejectControlUnavailable(batch);
        }, BATCH_AUTHORITY_GRACE_MS);
      }
      return;
    }
    if (batch.view.stage === 'authorizing') {
      this.rejectControlUnavailable(batch);
      return;
    }
    const entry = batch.view.entries[batch.view.currentIndex];
    batch.holdQueue = true;
    if (entry?.stage === 'queued') this.stop(batch, 'CONTROL_UNAVAILABLE');
  }

  async resumeQueue() {
    const batch = this.batch;
    if (!batch || batch.view.direction !== 'send' || batch.view.stage !== 'stopped') return;
    this.requireAuthority();
    const index = batch.view.currentIndex,
      entry = batch.view.entries[index];
    if (!entry || entry.progress?.stage === 'verified') return;
    this.deps.send({
      type: 'BATCH_CONTINUE',
      epoch: this.deps.epoch,
      batchId: batch.view.batchId,
      index
    });
    batch.holdQueue = false;
    batch.view.stage = 'transferring';
    delete batch.view.reason;
    if (!entry.progress || entry.progress.durableOffset === 0) {
      entry.stage = 'queued';
      this.publish(batch);
      this.startNext(batch);
    } else {
      this.publish(batch);
    }
  }

  async retrySave() {
    const batch = this.batch;
    if (
      !batch ||
      batch.view.direction !== 'receive' ||
      batch.view.stage !== 'stopped' ||
      batch.view.entries[batch.view.currentIndex]?.progress?.stage !== 'verified'
    )
      return;
    if (!this.deps.canChooseDirectory()) {
      if (!this.deps.allowMobileFallback) throw new Error('DIRECTORY_PICKER_UNSUPPORTED');
      await this.saveCurrent(batch);
      return;
    }
    const directory = await this.deps.chooseDirectory();
    if (!directory || !this.current(batch, 'stopped')) return;
    batch.directory = directory;
    batch.view.folderName = directory.name;
    await this.saveCurrent(batch);
  }

  async canResumeWithoutPicker(
    transferId: string,
    directory?: FileSystemDirectoryHandle | null
  ): Promise<boolean> {
    const canPick = this.deps.canChooseDirectory();
    if (!canPick) return !!this.deps.allowMobileFallback;
    const batch = this.batch;
    const currentEntry = batch?.view.entries[batch.view.currentIndex];
    const withinBatch =
      !!batch &&
      batch.view.direction === 'receive' &&
      (batch.view.stage === 'stopped' || batch.view.stage === 'transferring') &&
      currentEntry?.transferId === transferId &&
      !['verified', 'saving', 'saved'].includes(currentEntry.stage);
    if (withinBatch && batch.directory && batch.view.reason !== 'DIRECTORY_PERMISSION_DENIED') {
      if (await resolveWritableDirectory(batch.directory)) return true;
    }
    return (await resolveWritableDirectory(directory)) !== null;
  }

  async resumeRecord(
    record: TransferRecord,
    options?: { directory?: FileSystemDirectoryHandle | null; allowPicker?: boolean }
  ): Promise<boolean> {
    this.requireAuthority();
    if (this.closed || this.resume || !this.deps.file) throw new Error('BATCH_BUSY');
    const canPick = this.deps.canChooseDirectory();
    if (!canPick && !this.deps.allowMobileFallback) throw new Error('DIRECTORY_PICKER_UNSUPPORTED');
    const batch = this.batch;
    const currentEntry = batch?.view.entries[batch.view.currentIndex];
    const withinBatch =
      !!batch &&
      batch.view.direction === 'receive' &&
      (batch.view.stage === 'stopped' || batch.view.stage === 'transferring') &&
      currentEntry?.transferId === record.manifest.transferId &&
      !['verified', 'saving', 'saved'].includes(currentEntry.stage);
    if (this.busy() && !withinBatch) throw new Error('BATCH_BUSY');
    const resume: NonNullable<BatchController['resume']> = { id: record.manifest.transferId };
    this.resume = resume;
    try {
      let directory: FileSystemDirectoryHandle | null = null;
      if (withinBatch && batch.directory && batch.view.reason !== 'DIRECTORY_PERMISSION_DENIED') {
        directory = await resolveWritableDirectory(batch.directory);
      }
      if (!directory && options?.directory) {
        directory = await resolveWritableDirectory(options.directory);
      }
      if (!directory && canPick && options?.allowPicker !== false) {
        directory = await this.deps.chooseDirectory();
      }
      if (this.closed || this.resume !== resume) {
        if (this.closed && this.resume === resume) this.resume = undefined;
        return false;
      }
      if (canPick && !directory) {
        if (this.resume === resume) this.resume = undefined;
        if (options?.allowPicker === false) return false;
        if (withinBatch && this.current(batch, 'transferring')) {
          this.stop(batch, 'DIRECTORY_PERMISSION_DENIED');
        }
        return false;
      }
      this.requireAuthority();
      if (withinBatch) {
        if (!this.current(batch, 'stopped') && !this.current(batch, 'transferring'))
          throw new Error('BATCH_BUSY');
        if (directory) {
          batch.directory = directory;
          batch.view.folderName = directory.name;
        } else {
          batch.directory = undefined;
          batch.view.folderName = 'Browser storage (OPFS)';
        }
        batch.view.stage = 'transferring';
        delete batch.view.reason;
        this.publish(batch);
      } else if (directory) {
        resume.directory = directory;
      } else {
        resume.mobileFallback = true;
      }
      await this.deps.file.requestResume(record);
      return true;
    } catch (error) {
      if (this.resume === resume) this.resume = undefined;
      if (withinBatch && this.current(batch, 'transferring'))
        this.stop(batch, failureCode(error, 'RESUME_FAILED'));
      throw error;
    } finally {
      if (withinBatch && this.resume === resume) this.resume = undefined;
    }
  }

  onResumeOffer(record: TransferRecord) {
    const batch = this.batch;
    if (
      !batch ||
      batch.view.direction !== 'send' ||
      batch.view.stage !== 'stopped' ||
      batch.view.entries[batch.view.currentIndex]?.transferId !== record.manifest.transferId
    )
      return;
    batch.holdQueue = false;
    batch.view.stage = 'transferring';
    delete batch.view.reason;
    this.publish(batch);
  }

  private async saveResumed(resume: NonNullable<BatchController['resume']>) {
    if ((!resume.directory && !resume.mobileFallback) || !this.deps.file) return;
    const abort = new AbortController();
    resume.saving = abort;
    try {
      await this.deps.file.save(resume.id, resume.directory, abort.signal);
      if (!abort.signal.aborted) this.deps.onResumeSaved?.(resume.id);
    } catch (error) {
      this.deps.onResumeSaveError?.(failureCode(error, 'EXPORT_FAILED'));
    } finally {
      if (this.resume === resume) this.resume = undefined;
    }
  }

  dispose() {
    if (this.closed) return;
    this.closed = true;
    if (this.batch) {
      this.clearTimer(this.batch);
      this.batch.saving?.abort();
    }
    this.clearProgressPublishTimer();
    this.lastProgressPublishAt = undefined;
    this.clearAuthorityGrace();
    this.resolveAuthorityWaiter(false);
    this.resume?.saving?.abort();
    this.resume = undefined;
    this.clearPendingPermit();
    this.multipart.reset();
    this.isPausedState = false;
    this.permits.clear();
    this.batch = undefined;
  }

  private requireAuthority() {
    if (!this.deps.canAuthorize()) throw new Error('CONTROL_UNAVAILABLE');
  }
  private clearAuthorityGrace() {
    if (this.authorityTimer !== undefined) clearTimeout(this.authorityTimer);
    this.authorityTimer = undefined;
  }
  private resolveAuthorityWaiter(authorized: boolean) {
    const waiter = this.authorityWaiter;
    this.authorityWaiter = undefined;
    waiter?.(authorized);
  }
  private waitForAuthority(batch: Batch, timeoutMs: number): Promise<boolean> {
    if (this.deps.canAuthorize()) return Promise.resolve(true);
    if (this.closed || this.batch !== batch) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      let settled = false;
      let timer: Timer | undefined;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        if (this.authorityWaiter === done) this.authorityWaiter = undefined;
        resolve(ok);
      };
      this.authorityWaiter?.(false);
      this.authorityWaiter = done;
      timer = setTimeout(() => done(this.deps.canAuthorize()), timeoutMs);
    });
  }
  private async ensureAcceptAuthority(
    batch: Batch,
    stage: 'awaiting-consent' | 'choosing-directory'
  ): Promise<boolean> {
    if (this.deps.canAuthorize()) return true;
    const ok = await this.waitForAuthority(batch, BATCH_AUTHORITY_GRACE_MS);
    if (!this.current(batch, stage)) return false;
    if (batch.deadline !== undefined && this.now() >= batch.deadline) {
      this.expire(batch);
      return false;
    }
    if (!ok) {
      if (stage === 'awaiting-consent' && !this.deps.canAuthorize()) this.handleAuthorityChange();
      throw new Error('CONTROL_UNAVAILABLE');
    }
    return true;
  }
  private startAcceptedSend(batch: Batch) {
    batch.pendingAccept = false;
    this.clearAuthorityGrace();
    this.clearTimer(batch);
    batch.view.stage = 'transferring';
    this.publish(batch);
    this.startNext(batch);
  }
  private rejectControlUnavailable(batch: Batch) {
    if (batch.view.direction === 'receive')
      this.rejectMessage(batch.view.batchId, 'CONTROL_UNAVAILABLE');
    else if (batch.announced)
      this.bestEffort({
        type: 'BATCH_CANCEL',
        epoch: this.deps.epoch,
        batchId: batch.view.batchId
      });
    this.finish(batch, 'rejected', 'CONTROL_UNAVAILABLE');
  }
  private current(batch: Batch, stage: BatchSnapshot['stage']) {
    return !this.closed && this.batch === batch && batch.view.stage === stage;
  }
  private busy() {
    return !!this.batch && !['done', 'cancelled', 'rejected'].includes(this.batch.view.stage);
  }
  private publish(batch: Batch) {
    if (this.closed || this.batch !== batch) return;
    this.clearProgressPublishTimer();
    this.lastProgressPublishAt = this.now();
    this.snapshot = { ...batch.view, entries: batch.view.entries.map(entry => ({ ...entry })) };
    this.deps.onState?.(this.snapshot);
  }
  private clearProgressPublishTimer() {
    if (this.progressPublishTimer !== undefined) {
      clearTimeout(this.progressPublishTimer);
      this.progressPublishTimer = undefined;
    }
  }
  private scheduleProgressPublish(batch: Batch) {
    const elapsed =
      this.lastProgressPublishAt === undefined
        ? BATCH_PROGRESS_COALESCE_MS
        : this.now() - this.lastProgressPublishAt;
    if (elapsed < 0 || elapsed >= BATCH_PROGRESS_COALESCE_MS) {
      this.publish(batch);
      return;
    }
    if (this.progressPublishTimer !== undefined) return;
    this.progressPublishTimer = setTimeout(
      () => {
        this.progressPublishTimer = undefined;
        if (!this.closed && this.batch === batch && this.busy()) {
          this.publish(batch);
        }
      },
      Math.max(0, BATCH_PROGRESS_COALESCE_MS - elapsed)
    );
  }
  private clearTimer(batch: Batch) {
    if (batch.timer !== undefined) clearTimeout(batch.timer);
    batch.timer = undefined;
  }
  private clearPendingPermit() {
    if (this.pendingPermit) clearTimeout(this.pendingPermit.timer);
    this.pendingPermit = undefined;
  }
  private waitForConsent(batch: Batch) {
    batch.view.stage = 'awaiting-consent';
    batch.deadline = this.now() + BATCH_CONSENT_MS;
    batch.timer = setTimeout(() => this.expire(batch), BATCH_CONSENT_MS);
    this.publish(batch);
  }
  private expire(batch: Batch) {
    if (
      this.batch !== batch ||
      !['awaiting-consent', 'choosing-directory'].includes(batch.view.stage)
    )
      return;
    if (batch.view.direction === 'receive') this.rejectMessage(batch.view.batchId, 'BATCH_EXPIRED');
    else
      this.bestEffort({
        type: 'BATCH_CANCEL',
        epoch: this.deps.epoch,
        batchId: batch.view.batchId
      });
    this.finish(batch, 'rejected', 'BATCH_EXPIRED');
  }
  private finish(batch: Batch, stage: 'done' | 'rejected' | 'cancelled', reason?: string) {
    this.clearTimer(batch);
    this.clearProgressPublishTimer();
    this.lastProgressPublishAt = undefined;
    this.clearAuthorityGrace();
    this.resolveAuthorityWaiter(false);
    this.isPausedState = false;
    if (stage !== 'done') batch.saving?.abort();
    batch.view.stage = stage;
    batch.view.reason = reason;
    if (stage !== 'done') batch.directory = undefined;
    if (stage !== 'done') batch.files = [];
    this.publish(batch);
  }
  private bestEffort(message: BatchMessage) {
    try {
      this.deps.send(message);
      return true;
    } catch {
      return false;
    }
  }
  private rejectMessage(batchId: string, code: string) {
    this.bestEffort({ type: 'BATCH_REJECT', epoch: this.deps.epoch, batchId, code });
  }
}

export function createBatchController(deps: BatchDependencies): BatchController {
  return new BatchController(deps);
}
