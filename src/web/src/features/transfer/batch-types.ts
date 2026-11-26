export const BATCH_MAX_FILES = 1024;
export const BATCH_CONSENT_MS = 120_000;
export const BATCH_AUTHORITY_GRACE_MS = 30_000;

export interface BatchEntry {
  transferId: string;
  name: string;
  size: number;
}
export type BatchStage =
  | 'authorizing'
  | 'awaiting-consent'
  | 'choosing-directory'
  | 'transferring'
  | 'stopped'
  | 'done'
  | 'cancelled'
  | 'rejected';
export type BatchItemStage = 'queued' | 'transferring' | 'verified' | 'saving' | 'saved' | 'failed';
export interface BatchItem extends BatchEntry {
  stage: BatchItemStage;
  progress?: TransferProgress;
  savedFileName?: string;
  remoteSaved?: boolean;
}
export interface BatchSnapshot {
  batchId: string;
  direction: 'send' | 'receive';
  stage: BatchStage;
  currentIndex: number;
  entries: BatchItem[];
  reason?: string;
  folderName?: string;
}
type BatchIdentity = { epoch: string; batchId: string };
export type BatchMessage = BatchIdentity &
  (
    | { type: 'BATCH_OFFER'; permitId: string; entries: BatchEntry[] }
    | {
        type: 'BATCH_OFFER_START';
        permitId: string;
        totalFiles: number;
        totalBytes: number;
        partsCount: number;
      }
    | { type: 'BATCH_OFFER_PART'; partIndex: number; entries: BatchEntry[] }
    | { type: 'BATCH_OFFER_COMMIT' }
    | { type: 'BATCH_ACCEPT' | 'BATCH_CANCEL' | 'BATCH_DONE' }
    | { type: 'BATCH_REJECT'; code: string }
    | { type: 'BATCH_FILE_SAVED'; transferId: string; index: number; holdQueue?: true }
    | { type: 'BATCH_STOP'; index?: number; code?: string; reason?: string }
    | { type: 'BATCH_CONTINUE'; index?: number }
    | { type: 'BATCH_RESUME'; completedIndices: number[]; nextIndex?: number }
  );
import type { TransferProgress } from './protocol-types';
