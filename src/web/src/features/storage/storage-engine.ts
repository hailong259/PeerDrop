import type { FileManifest, TransferStage } from '../transfer/protocol-types';
import { transferStages } from '../transfer/protocol-types';
import { validateManifest } from '../transfer/manifest';
import { BLOCK_BYTES, isUint, isUuid } from '../transfer/protocol-validation';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type {
  BlockRecord,
  Checkpoint,
  CommitTimings,
  CreateTransferOptions,
  JournalPort,
  LockedFile,
  PipelinedCommit,
  StorageIo,
  StorageBoundary,
  StoragePort,
  TransferRecord
} from './storage-types';
import { StorageError } from './storage-types';
import { hashBlock, readExactly, recoverPrefix } from './recovery';
const FLUSH_BLOCK_INTERVAL = 8;
const MAX_ACTOR_ID_LENGTH = 128;
function validateActorId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ACTOR_ID_LENGTH)
    throw new StorageError('STORAGE_ACTOR_INVALID');
}
/** A block that finished stage A and waits for its journal transaction (stage B). */
interface StagedBlock {
  block: BlockRecord;
  durableOffset: number;
  timings: Omit<CommitTimings, 'journalMs' | 'journalGroupIndex'>;
  resolve: (checkpoint: Checkpoint) => void;
  reject: (error: unknown) => void;
}
/** Per-transfer commit pipeline state. Cleared by `recover`, `close` and `discard`. */
interface CommitPipeline {
  /** Next block stage A accepts. Runs ahead of the journaled checkpoint. */
  writeCursor: { nextIndex: number; offset: number } | null;
  /** Tail of the serial stage A chain. Never rejects. */
  stageA: Promise<void>;
  /** Blocks written but not yet in a journal transaction, in index order. */
  queue: StagedBlock[];
  /** The one journal transaction in flight for this transfer. Never rejects. */
  inFlight: Promise<void> | null;
  /** First stage A or stage B error. Every later block rejects with it. */
  failure: { error: unknown } | null;
}
export class DurableStorage implements StoragePort {
  private files = new Map<string, LockedFile>();
  private records = new Map<string, TransferRecord>();
  private pipelines = new Map<string, CommitPipeline>();
  constructor(
    private io: StorageIo,
    private journal: JournalPort,
    private boundary: (name: StorageBoundary) => void | Promise<void> = () => {},
    private memory: (bytes: number) => void = () => {}
  ) {}
  private async record(id: string) {
    if (!isUuid(id)) throw new StorageError('TRANSFER_ID_INVALID');
    const cached = this.records.get(id);
    if (cached) return cached;
    const record = await this.journal.get(id);
    if (!record) throw new StorageError('PARTIAL_NOT_FOUND');
    validateManifest(record.manifest);
    if (
      record.schemaVersion !== 1 ||
      record.manifest.transferId !== id ||
      record.locator !== `${id}.partial`
    )
      throw new StorageError('JOURNAL_INVALID');
    if (this.files.has(id)) this.records.set(id, record);
    return record;
  }
  private async file(record: TransferRecord, create = false) {
    const id = record.manifest.transferId;
    let file = this.files.get(id);
    if (!file) {
      file = await this.io.open(id, record.locator, create);
      this.files.set(id, file);
    }
    return file;
  }
  async create(input: FileManifest, options?: CreateTransferOptions) {
    const manifest = structuredClone(validateManifest(input)),
      id = manifest.transferId;
    if (options !== undefined && (typeof options !== 'object' || options === null))
      throw new StorageError('STORAGE_REQUEST_INVALID');
    const remoteActorId = options?.remoteActorId;
    if (remoteActorId !== undefined) validateActorId(remoteActorId);
    if (await this.journal.get(id)) throw new StorageError('PARTIAL_ALREADY_EXISTS');
    this.pipelines.delete(id);
    const record: TransferRecord = {
      schemaVersion: 1,
      manifest,
      checkpoint: { durableOffset: 0, nextBlockIndex: 0 },
      stage: 'transferring',
      updatedAt: Date.now(),
      locator: `${id}.partial`,
      ...(remoteActorId === undefined ? {} : { remoteActorId })
    };
    const file = await this.file(record, true);
    try {
      await file.truncate(0);
      await file.flush();
      await this.journal.put(record);
      this.records.set(id, record);
      return record;
    } catch (error) {
      await this.close(id);
      throw error;
    }
  }
  /** Compatibility form of `beginCommit`: settles when the block's journal transaction has. */
  commitBlock(id: string, index: number, bytes: Uint8Array, expectedSha256: string) {
    return this.beginCommit(id, index, bytes, expectedSha256).committed;
  }
  /**
   * Two-stage commit. Stage A (validate against the write cursor, hash, write, flush per policy)
   * runs serially per transfer and settles `written`. Stage B groups every written block into one
   * journal transaction while the previous one is in flight, and settles `committed` in index
   * order only after the transaction that holds the block. A journal record therefore never
   * references bytes whose write has not completed.
   */
  beginCommit(
    id: string,
    index: number,
    bytes: Uint8Array,
    expectedSha256: string
  ): PipelinedCommit {
    if (!isUuid(id)) {
      const error = new StorageError('TRANSFER_ID_INVALID'),
        written = Promise.reject(error);
      written.catch(() => {});
      return { written, committed: Promise.reject(error) };
    }
    const pipeline = this.pipeline(id);
    let resolve!: (checkpoint: Checkpoint) => void, reject!: (error: unknown) => void;
    const committed = new Promise<Checkpoint>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const written = pipeline.stageA
      .then(() => this.writeBlock(pipeline, id, index, bytes, expectedSha256))
      .then(
        staged => {
          // Stage B may have failed while this block was being written.
          if (pipeline.failure) {
            reject(pipeline.failure.error);
            return;
          }
          pipeline.queue.push({ ...staged, resolve, reject });
          this.pump(id, pipeline);
        },
        (error: unknown) => {
          pipeline.failure ??= { error };
          reject(error);
          throw error;
        }
      );
    pipeline.stageA = written.catch(() => {});
    return { written, committed };
  }
  private pipeline(id: string) {
    let pipeline = this.pipelines.get(id);
    if (!pipeline) {
      pipeline = {
        writeCursor: null,
        stageA: Promise.resolve(),
        queue: [],
        inFlight: null,
        failure: null
      };
      this.pipelines.set(id, pipeline);
    }
    return pipeline;
  }
  /** Stage A. Throws on any validation, hash, write or flush error. */
  private async writeBlock(
    pipeline: CommitPipeline,
    id: string,
    index: number,
    bytes: Uint8Array,
    expectedSha256: string
  ): Promise<Omit<StagedBlock, 'resolve' | 'reject'>> {
    if (pipeline.failure) throw pipeline.failure.error;
    const record = await this.record(id);
    const cursor = pipeline.writeCursor ?? {
      nextIndex: record.checkpoint.nextBlockIndex,
      offset: record.checkpoint.durableOffset
    };
    const offset = cursor.offset;
    if (
      !isUint(index) ||
      index !== cursor.nextIndex ||
      offset !== index * BLOCK_BYTES ||
      !['transferring', 'paused', 'recovering'].includes(record.stage) ||
      !(bytes instanceof Uint8Array) ||
      bytes.length === 0 ||
      bytes.length !== Math.min(BLOCK_BYTES, record.manifest.size - offset)
    )
      throw new StorageError('STORAGE_BLOCK_INVALID');
    const hashStart = performance.now();
    if ((await hashBlock(bytes)) !== expectedSha256) throw new StorageError('BLOCK_HASH_MISMATCH');
    const hashMs = performance.now() - hashStart;
    await this.boundary('hash');
    const file = await this.file(record);
    // Stage B builds its record from the cache, so keep it once the file is open.
    if (!this.records.has(id)) this.records.set(id, record);
    const writeStart = performance.now();
    let written = 0;
    while (written < bytes.length) {
      const n = await file.write(bytes.subarray(written), offset + written);
      if (!isUint(n) || n === 0 || n > bytes.length - written)
        throw new StorageError('STORAGE_WRITE_FAILED');
      written += n;
    }
    const writeMs = performance.now() - writeStart;
    await this.boundary('write-complete');
    let flushMs = 0;
    const isLastBlock = offset + bytes.length >= record.manifest.size;
    if (index <= 1 || isLastBlock || (index + 1) % FLUSH_BLOCK_INTERVAL === 0) {
      const flushStart = performance.now();
      await file.flush();
      flushMs = performance.now() - flushStart;
      await this.boundary('flush');
    }
    const durableOffset = offset + bytes.length;
    pipeline.writeCursor = { nextIndex: index + 1, offset: durableOffset };
    return {
      block: { transferId: id, index, length: bytes.length, sha256: expectedSha256 },
      durableOffset,
      timings: { hashMs, writeMs, flushMs }
    };
  }
  /** Starts one journal transaction with every queued block, unless one is in flight. */
  private pump(id: string, pipeline: CommitPipeline) {
    if (pipeline.inFlight || pipeline.queue.length === 0) return;
    const group = pipeline.queue.splice(0);
    if (pipeline.failure) {
      for (const staged of group) staged.reject(pipeline.failure.error);
      return;
    }
    pipeline.inFlight = this.commitGroup(id, pipeline, group).finally(() => {
      pipeline.inFlight = null;
      this.pump(id, pipeline);
    });
  }
  /** Stage B. Rejects the whole group, and poisons the transfer, on any error. */
  private async commitGroup(id: string, pipeline: CommitPipeline, group: StagedBlock[]) {
    try {
      const base = this.records.get(id) ?? (await this.record(id)),
        last = group[group.length - 1]!;
      const updated: TransferRecord = {
        ...base,
        checkpoint: { durableOffset: last.durableOffset, nextBlockIndex: last.block.index + 1 },
        stage: 'transferring',
        updatedAt: Date.now()
      };
      const journalStart = performance.now();
      await this.journal.commitMany(
        updated,
        group.map(staged => staged.block)
      );
      // The transaction time is split evenly across its blocks, so summing per-block
      // timings gives the real journal time.
      const journalMs = (performance.now() - journalStart) / group.length;
      if (this.files.has(id)) this.records.set(id, updated);
      await this.boundary('journal-commit');
      group.forEach((staged, journalGroupIndex) =>
        staged.resolve({
          durableOffset: staged.durableOffset,
          nextBlockIndex: staged.block.index + 1,
          timings: { ...staged.timings, journalMs, journalGroupIndex }
        })
      );
    } catch (error) {
      pipeline.failure ??= { error };
      for (const staged of group) staged.reject(error);
    }
  }
  /** Waits until no stage A or stage B work is pending for `id`. Ignores their errors. */
  private async drain(id: string) {
    const pipeline = this.pipelines.get(id);
    if (!pipeline) return;
    for (;;) {
      const stageA = pipeline.stageA;
      await stageA;
      if (pipeline.inFlight) {
        await pipeline.inFlight;
        continue;
      }
      if (stageA === pipeline.stageA && pipeline.queue.length === 0) return;
    }
  }
  /** Drains, then drops the write cursor and any poison for `id`. */
  private async resetPipeline(id: string) {
    await this.drain(id);
    this.pipelines.delete(id);
  }
  async recover(id: string) {
    await this.resetPipeline(id);
    const record = await this.record(id);
    const recovered = await recoverPrefix(
      record,
      await this.file(record),
      this.journal,
      this.memory
    );
    if (this.files.has(id)) this.records.set(id, recovered);
    return recovered;
  }
  async verify(id: string, expectedSha256?: string, computedSha256?: string) {
    await this.drain(id);
    const record = await this.record(id);
    if (record.checkpoint.durableOffset !== record.manifest.size)
      throw new StorageError('FILE_INCOMPLETE');
    const file = await this.file(record);
    if ((await file.size()) !== record.manifest.size) throw new StorageError('FILE_SIZE_MISMATCH');
    let targetSha = expectedSha256 ?? record.manifest.fullFileSha256;
    await this.journal.put({ ...record, stage: 'verifying', updatedAt: Date.now() });
    let valid = false;
    if (targetSha && computedSha256 && computedSha256 === targetSha) {
      valid = true;
    } else {
      const hash = sha256.create();
      try {
        for (let offset = 0; offset < record.manifest.size; offset += BLOCK_BYTES) {
          hash.update(
            await readExactly(
              file,
              offset,
              Math.min(BLOCK_BYTES, record.manifest.size - offset),
              this.memory
            )
          );
          this.memory(0);
        }
        const digest = bytesToHex(hash.digest());
        if (targetSha) {
          valid = digest === targetSha;
        } else {
          targetSha = digest;
          valid = true;
        }
      } finally {
        this.memory(0);
        hash.destroy();
      }
    }
    const verifiedRecord: TransferRecord = {
      ...record,
      manifest: { ...record.manifest, fullFileSha256: targetSha },
      stage: valid ? 'verified' : 'failed',
      updatedAt: Date.now()
    };
    await this.journal.put(verifiedRecord);
    if (this.files.has(id)) this.records.set(id, verifiedRecord);
    return valid;
  }
  async getFile(id: string) {
    const record = await this.record(id);
    return (await this.file(record)).snapshot();
  }
  get(id: string) {
    const cached = this.records.get(id);
    return cached ? Promise.resolve(cached) : this.journal.get(id);
  }
  list() {
    return this.journal.list();
  }
  async setStage(id: string, stage: TransferStage) {
    if (!transferStages.includes(stage)) throw new StorageError('STORAGE_STAGE_INVALID');
    await this.drain(id);
    const record = { ...(await this.record(id)), stage, updatedAt: Date.now() };
    await this.journal.put(record);
    if (this.files.has(id)) this.records.set(id, record);
    return record;
  }
  async setRemoteActor(id: string, remoteActorId: string) {
    validateActorId(remoteActorId);
    await this.drain(id);
    const record = { ...(await this.record(id)), remoteActorId, updatedAt: Date.now() };
    await this.journal.put(record);
    if (this.files.has(id)) this.records.set(id, record);
    return record;
  }
  async markSaved(id: string, savedFileName: string) {
    await this.drain(id);
    const current = await this.record(id);
    if (
      current.checkpoint.durableOffset !== current.manifest.size ||
      !['verified', 'exporting', 'saved'].includes(current.stage)
    )
      throw new StorageError('EXPORT_UNVERIFIED');
    const record: TransferRecord = {
      ...current,
      stage: 'saved',
      savedFileName,
      updatedAt: Date.now()
    };
    await this.journal.put(record);
    if (this.files.has(id)) this.records.set(id, record);
    return record;
  }
  async close(id: string) {
    await this.resetPipeline(id);
    this.records.delete(id);
    const file = this.files.get(id);
    if (file) {
      this.files.delete(id);
      await file.release();
    }
  }
  async discard(id: string) {
    await this.resetPipeline(id);
    const record = await this.record(id),
      file = await this.file(record, true);
    // Keep the Web Lock until the journal and file are both removed.
    try {
      this.records.delete(id);
      file.closeHandle();
      await this.io.remove(record.locator);
      await this.journal.remove(id);
    } finally {
      await this.close(id);
    }
  }
}
