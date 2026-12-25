import type { TransferRecord } from '../storage/storage-types';
import type { TransferStage } from './protocol-types';

const RESUMABLE_STAGES: ReadonlySet<TransferStage> = new Set([
  'transferring',
  'paused',
  'recovering'
]);

/** Errors that mean the partial can never resume automatically, so retrying is pointless. */
export const AUTO_RESUME_TERMINAL_CODES: ReadonlySet<string> = new Set([
  'PARTIAL_NOT_FOUND',
  'MANIFEST_MISMATCH',
  'STORAGE_LOCKED'
]);

/** Errors where auto-resume needs user action right now; stop retrying and fall back immediately. */
export const AUTO_RESUME_FALLBACK_CODES: ReadonlySet<string> = new Set([
  'DIRECTORY_PERMISSION_REQUIRED'
]);

export const AUTO_RESUME_DEFAULT_ATTEMPTS = 3;
export const AUTO_RESUME_RETRY_DELAY_MS = 500;
/** Busy checks before giving up, so a long unrelated transfer cannot keep the coordinator alive. */
export const AUTO_RESUME_MAX_BUSY_CHECKS = 10;

export function isAutoResumeCandidate(record: TransferRecord, remoteActorId: string): boolean {
  return (
    remoteActorId !== '' &&
    record.remoteActorId === remoteActorId &&
    RESUMABLE_STAGES.has(record.stage) &&
    record.checkpoint.durableOffset < record.manifest.size
  );
}

/**
 * Picks the partial to resume with `remoteActorId`: the eligible record with the greatest
 * `updatedAt`. Ties go to the lexicographically smallest `transferId`. Returns `null` when no
 * record is eligible. Does not mutate `records`.
 */
export function selectAutoResumeCandidate(
  records: readonly TransferRecord[],
  remoteActorId: string
): TransferRecord | null {
  let best: TransferRecord | null = null;
  for (const record of records) {
    if (!isAutoResumeCandidate(record, remoteActorId)) continue;
    if (
      !best ||
      record.updatedAt > best.updatedAt ||
      (record.updatedAt === best.updatedAt && record.manifest.transferId < best.manifest.transferId)
    ) {
      best = record;
    }
  }
  return best;
}

export interface AutoResumeCoordinatorOptions {
  list: () => Promise<TransferRecord[]>;
  remoteActorId: string;
  /** Recovers the record from storage and starts the resume. Resolves `false` when it did not start. */
  resume: (record: TransferRecord) => Promise<boolean>;
  canAuthorize: () => boolean;
  /** Subscribes to signaling authority changes. Returns the unsubscribe function. */
  onAuthorityChange: (listener: () => void) => () => void;
  isBusy?: () => boolean;
  waitForProtocol: () => Promise<void>;
  /** Called when nothing resumes automatically (the `sendResumeAvailable` path). */
  fallback: (records: TransferRecord[]) => void;
  onStarted?: (record: TransferRecord) => void;
  onGiveUp?: (code: string) => void;
  maxAttempts?: number;
  retryDelayMs?: number;
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

function errorCode(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'RESUME_FAILED';
}

/**
 * Resumes the newest durable partial from the current remote actor once the protocol is ready and
 * signaling authority is available. Runs at most one resume at a time and stops on success,
 * dispose, a terminal storage error, or `maxAttempts` failures.
 */
export class AutoResumeCoordinator {
  private started = false;
  private disposed = false;
  private authorityEpoch = 0;
  private unsubscribe: (() => void) | undefined;
  private wake: (() => void) | undefined;
  private timer: unknown;
  private hasTimer = false;

  constructor(private readonly options: AutoResumeCoordinatorOptions) {}

  async start(): Promise<void> {
    if (this.started || this.disposed) return;
    this.started = true;
    try {
      await this.run();
    } catch {
      // Protocol or storage listing failed. Startup auto-resume is best effort.
    } finally {
      this.cleanup();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cleanup();
    this.resolveWake();
  }

  private async run(): Promise<void> {
    const opts = this.options;
    await opts.waitForProtocol();
    if (this.disposed) return;
    const records = await opts.list();
    if (this.disposed) return;
    const candidate = selectAutoResumeCandidate(records, opts.remoteActorId);
    if (!candidate) {
      opts.fallback(records);
      return;
    }

    this.unsubscribe = opts.onAuthorityChange(() => {
      this.authorityEpoch += 1;
      this.resolveWake();
    });

    const maxAttempts = Math.max(1, opts.maxAttempts ?? AUTO_RESUME_DEFAULT_ATTEMPTS);
    let failures = 0;
    let busyChecks = 0;
    while (!this.disposed) {
      if (!opts.canAuthorize()) {
        await this.waitForWake(false);
        continue;
      }
      if (opts.isBusy?.()) {
        busyChecks += 1;
        if (busyChecks > AUTO_RESUME_MAX_BUSY_CHECKS) {
          opts.onGiveUp?.('TRANSFER_BUSY');
          return;
        }
        await this.waitForWake(true);
        continue;
      }

      const epochAtAttempt = this.authorityEpoch;
      let code: string;
      try {
        const started = await opts.resume(candidate);
        if (this.disposed) return;
        if (started) {
          opts.onStarted?.(candidate);
          return;
        }
        code = 'RESUME_NOT_STARTED';
      } catch (error) {
        if (this.disposed) return;
        code = errorCode(error);
      }

      if (AUTO_RESUME_TERMINAL_CODES.has(code)) {
        opts.onGiveUp?.(code);
        return;
      }
      if (AUTO_RESUME_FALLBACK_CODES.has(code)) {
        opts.onGiveUp?.(code);
        opts.fallback(records);
        return;
      }
      failures += 1;
      if (failures >= maxAttempts) {
        opts.onGiveUp?.(code);
        opts.fallback(records);
        return;
      }
      if (code === 'CONTROL_UNAVAILABLE') {
        // Authority dropped mid-attempt. Retry only after it changes again, unless it already did.
        if (this.authorityEpoch === epochAtAttempt) await this.waitForWake(false);
      } else {
        await this.waitForWake(true);
      }
    }
  }

  /** Resolves on the next authority change, on dispose, or after the retry delay when `timed`. */
  private waitForWake(timed: boolean): Promise<void> {
    return new Promise(resolve => {
      this.wake = resolve;
      if (timed) {
        const set = this.options.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
        this.timer = set(
          () => this.resolveWake(),
          this.options.retryDelayMs ?? AUTO_RESUME_RETRY_DELAY_MS
        );
        this.hasTimer = true;
      }
    });
  }

  private resolveWake(): void {
    this.clearTimer();
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  private clearTimer(): void {
    if (!this.hasTimer) return;
    this.hasTimer = false;
    const clear =
      this.options.clearTimeout ??
      ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    clear(this.timer);
    this.timer = undefined;
  }

  private cleanup(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.clearTimer();
  }
}
