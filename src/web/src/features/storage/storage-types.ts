import type { FileManifest, TransferStage } from '../transfer/protocol-types';
/** Per-stage storage durations in milliseconds. Local diagnostics only, never sent on the wire. */
export interface CommitTimings {
  hashMs: number;
  writeMs: number;
  flushMs: number;
  journalMs: number;
  /** Position of the block inside its journal transaction. 0 marks the transaction's first block. */
  journalGroupIndex?: number;
}
export interface Checkpoint {
  durableOffset: number;
  nextBlockIndex: number;
  timings?: CommitTimings;
}
export interface TransferRecord {
  schemaVersion: 1;
  manifest: FileManifest;
  checkpoint: Checkpoint;
  stage: TransferStage;
  updatedAt: number;
  locator: string;
  savedFileName?: string;
  /** Actor that sent this partial. Absent on records written before auto-resume existed. */
  remoteActorId?: string;
}
export interface CreateTransferOptions {
  remoteActorId?: string;
}
export interface BlockRecord {
  transferId: string;
  index: number;
  length: number;
  sha256: string;
}
/**
 * Two-stage block commit. `written` settles when the block is hashed, written and flushed per
 * policy (stage A). `committed` settles after the journal transaction holding the block (stage B).
 */
export interface PipelinedCommit {
  written: Promise<void>;
  committed: Promise<Checkpoint>;
}
export interface StoragePort {
  readonly handlesStreamingHash?: boolean;
  onBuffer?(listener: (bytes: number) => void): () => void;
  interrupt?(transferId: string): Promise<void>;
  create(manifest: FileManifest, options?: CreateTransferOptions): Promise<TransferRecord>;
  commitBlock(
    transferId: string,
    index: number,
    bytes: Uint8Array,
    expectedSha256: string
  ): Promise<Checkpoint>;
  recover(transferId: string): Promise<TransferRecord>;
  verify(transferId: string, expectedSha256?: string, computedSha256?: string): Promise<boolean>;
  getFile(transferId: string): Promise<File>;
  get(transferId: string): Promise<TransferRecord | null>;
  setStage(transferId: string, stage: TransferStage): Promise<TransferRecord>;
  setRemoteActor(transferId: string, remoteActorId: string): Promise<TransferRecord>;
  markSaved(transferId: string, savedFileName: string): Promise<TransferRecord>;
  list(): Promise<TransferRecord[]>;
  close(transferId: string): Promise<void>;
  discard(transferId: string): Promise<void>;
}
export interface StorageCapabilities {
  secureContext: boolean;
  opfs: boolean;
  syncAccessHandle: boolean;
  indexedDb: boolean;
  webLocks: boolean;
  quotaBytes: number | null;
  usageBytes: number | null;
  persistent: boolean;
}
export class StorageError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'StorageError';
  }
}
export interface LockedFile {
  read(bytes: Uint8Array, offset: number): number | Promise<number>;
  write(bytes: Uint8Array, offset: number): number | Promise<number>;
  flush(): void | Promise<void>;
  size(): number | Promise<number>;
  truncate(size: number): void | Promise<void>;
  closeHandle(): void;
  snapshot(): Promise<File>;
  release(): Promise<void>;
}
export interface StorageIo {
  open(id: string, locator: string, create: boolean): Promise<LockedFile>;
  remove(locator: string): Promise<void>;
}
export interface JournalPort {
  get(id: string): Promise<TransferRecord | null>;
  list(): Promise<TransferRecord[]>;
  put(record: TransferRecord): Promise<void>;
  block(id: string, index: number): Promise<BlockRecord | null>;
  commit(record: TransferRecord, block: BlockRecord): Promise<void>;
  /** Writes the record and every block in one transaction. */
  commitMany(record: TransferRecord, blocks: BlockRecord[]): Promise<void>;
  rollback(record: TransferRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

export type StorageWorkerOperation =
  | 'probe'
  | 'create'
  | 'commitBlock'
  | 'recover'
  | 'verify'
  | 'getFile'
  | 'get'
  | 'setStage'
  | 'setRemoteActor'
  | 'markSaved'
  | 'list'
  | 'close'
  | 'discard';

export type StorageWorkerArgs<Op extends StorageWorkerOperation> = Op extends 'probe'
  ? []
  : Op extends keyof StoragePort
    ? StoragePort[Op] extends (...args: infer A) => unknown
      ? A
      : never
    : never;

export type StorageWorkerRequest = {
  [Op in StorageWorkerOperation]: { id: number; op: Op; args: StorageWorkerArgs<Op> };
}[StorageWorkerOperation];

export type StorageWorkerResponse =
  | { type: 'storage-buffer'; bufferBytes: number }
  | { id: number; value: unknown }
  | { id: number; error: string };

export type StorageBoundary = 'hash' | 'write-complete' | 'flush' | 'journal-commit';
