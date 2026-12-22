import type { FileManifest, TransferStage } from '../transfer/protocol-types';
import { transferStages } from '../transfer/protocol-types';
import { validateManifest } from '../transfer/manifest';
import { BLOCK_BYTES, isUint, isUuid } from '../transfer/protocol-validation';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type {
  JournalPort,
  LockedFile,
  StorageIo,
  StorageBoundary,
  StoragePort,
  TransferRecord
} from './storage-types';
import { StorageError } from './storage-types';
import { hashBlock, readExactly, recoverPrefix } from './recovery';
const FLUSH_BLOCK_INTERVAL = 8;
export class DurableStorage implements StoragePort {
  private files = new Map<string, LockedFile>();
  private records = new Map<string, TransferRecord>();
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
  async create(input: FileManifest) {
    const manifest = structuredClone(validateManifest(input)),
      id = manifest.transferId;
    if (await this.journal.get(id)) throw new StorageError('PARTIAL_ALREADY_EXISTS');
    const record: TransferRecord = {
      schemaVersion: 1,
      manifest,
      checkpoint: { durableOffset: 0, nextBlockIndex: 0 },
      stage: 'transferring',
      updatedAt: Date.now(),
      locator: `${id}.partial`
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
  async commitBlock(id: string, index: number, bytes: Uint8Array, expectedSha256: string) {
    const record = await this.record(id),
      offset = record.checkpoint.durableOffset;
    if (
      !isUint(index) ||
      index !== record.checkpoint.nextBlockIndex ||
      offset !== index * BLOCK_BYTES ||
      !['transferring', 'paused', 'recovering'].includes(record.stage) ||
      !(bytes instanceof Uint8Array) ||
      bytes.length === 0 ||
      bytes.length !== Math.min(BLOCK_BYTES, record.manifest.size - offset)
    )
      throw new StorageError('STORAGE_BLOCK_INVALID');
    if ((await hashBlock(bytes)) !== expectedSha256) throw new StorageError('BLOCK_HASH_MISMATCH');
    await this.boundary('hash');
    const file = await this.file(record);
    let written = 0;
    while (written < bytes.length) {
      const n = await file.write(bytes.subarray(written), offset + written);
      if (!isUint(n) || n === 0 || n > bytes.length - written)
        throw new StorageError('STORAGE_WRITE_FAILED');
      written += n;
    }
    await this.boundary('write-complete');
    const isLastBlock = offset + bytes.length >= record.manifest.size;
    if (index === 0 || isLastBlock || (index + 1) % FLUSH_BLOCK_INTERVAL === 0) {
      await file.flush();
      await this.boundary('flush');
    }
    const checkpoint = { durableOffset: offset + bytes.length, nextBlockIndex: index + 1 };
    const updated: TransferRecord = {
      ...record,
      checkpoint,
      stage: 'transferring',
      updatedAt: Date.now()
    };
    await this.journal.commit(updated, {
      transferId: id,
      index,
      length: bytes.length,
      sha256: expectedSha256
    });
    if (this.files.has(id)) this.records.set(id, updated);
    await this.boundary('journal-commit');
    return checkpoint;
  }
  async recover(id: string) {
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
    const record = { ...(await this.record(id)), stage, updatedAt: Date.now() };
    await this.journal.put(record);
    if (this.files.has(id)) this.records.set(id, record);
    return record;
  }
  async markSaved(id: string, savedFileName: string) {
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
    this.records.delete(id);
    const file = this.files.get(id);
    if (file) {
      this.files.delete(id);
      await file.release();
    }
  }
  async discard(id: string) {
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
