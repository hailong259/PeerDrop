import { createHash, randomUUID } from 'node:crypto';
import {
  createTransferController,
  type TransferController
} from '../../src/features/transfer/transfer-controller';
import { hashBlobInChunks } from '../../src/features/transfer/hash-core';
import type {
  FileManifest,
  ResumeAvailableEntry
} from '../../src/features/transfer/protocol-types';
import type { StoragePort, TransferRecord } from '../../src/features/storage/storage-types';
import type { TransferPermit } from '../../src/features/pairing/session-types';
import type { BatchMessage } from '../../src/features/transfer/batch-types';

export const epoch = '650e8400-e29b-41d4-a716-446655440001',
  sessionId = '750e8400-e29b-41d4-a716-446655440002';
export const actorA = '850e8400-e29b-41d4-a716-446655440003',
  actorB = '950e8400-e29b-41d4-a716-446655440004';
const controllers: TransferController[] = [];
export function cleanupTransfers() {
  controllers.splice(0).forEach(c => c.dispose());
}
export class Channel extends EventTarget {
  peer!: Channel;
  readyState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  autoDrain = true;
  corrupt = false;
  controls: string[] = [];
  binaryCount = 0;
  dropMessages = false;
  send(data: string | ArrayBuffer) {
    if (this.readyState !== 'open') throw new Error('closed');
    const bytes =
      typeof data === 'string' ? new TextEncoder().encode(data).length : data.byteLength;
    this.bufferedAmount += bytes;
    let delivered = data;
    if (typeof data === 'string') this.controls.push(data);
    else {
      this.binaryCount++;
      delivered = data.slice(0);
      if (this.corrupt) {
        const view = new Uint8Array(delivered);
        view[64] = (view[64] ?? 0) ^ 1;
        this.corrupt = false;
      }
    }
    if (!this.dropMessages)
      queueMicrotask(() =>
        this.peer.dispatchEvent(new MessageEvent('message', { data: delivered }))
      );
    if (this.autoDrain) this.bufferedAmount = 0;
  }
  drain() {
    this.bufferedAmount = 0;
    this.dispatchEvent(new Event('bufferedamountlow'));
  }
  close() {
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
    if (this.peer.readyState !== 'closed') {
      this.peer.readyState = 'closed';
      this.peer.dispatchEvent(new Event('close'));
    }
  }
}
function storage() {
  let record: TransferRecord | null = null,
    hash = createHash('sha256'),
    hold: Promise<void> | undefined,
    commits: Promise<void> = Promise.resolve();
  const api: StoragePort = {
    create: async (manifest, options) => {
      hash = createHash('sha256');
      return (record = {
        schemaVersion: 1,
        manifest,
        checkpoint: { durableOffset: 0, nextBlockIndex: 0 },
        stage: 'transferring',
        updatedAt: 0,
        locator: manifest.transferId + '.partial',
        ...(options?.remoteActorId === undefined ? {} : { remoteActorId: options.remoteActorId })
      });
    },
    // The receiver starts several commits before earlier ones settle. Serialize them, like the
    // real storage does per transfer, so a `hold` set mid-transfer cannot reorder blocks.
    commitBlock: (_id, index, bytes, expected) => {
      const result = commits.then(async () => {
        await hold;
        if (createHash('sha256').update(bytes).digest('hex') !== expected)
          throw new Error('BLOCK_HASH_MISMATCH');
        hash.update(bytes);
        record!.checkpoint = {
          durableOffset: record!.checkpoint.durableOffset + bytes.length,
          nextBlockIndex: index + 1
        };
        return { ...record!.checkpoint };
      });
      commits = result.then(
        () => {},
        () => {}
      );
      return result;
    },
    verify: async (_id?: string, expectedSha?: string, computedSha?: string) => {
      const targetSha = expectedSha ?? record?.manifest.fullFileSha256;
      if (!targetSha) return false;
      let valid = false;
      if (computedSha !== undefined) {
        valid = computedSha === targetSha;
      } else {
        try {
          valid = hash.digest('hex') === targetSha;
        } catch {
          valid = false;
        }
      }
      if (record) {
        record.manifest = { ...record.manifest, fullFileSha256: targetSha };
        record.stage = valid ? 'verified' : 'failed';
      }
      return valid;
    },
    get: async () => record,
    setStage: async (_id, stage) => {
      record!.stage = stage;
      return record!;
    },
    setRemoteActor: async (_id, remoteActorId) => {
      record!.remoteActorId = remoteActorId;
      return record!;
    },
    markSaved: async (_id, savedFileName) => {
      record!.stage = 'saved';
      record!.savedFileName = savedFileName;
      return record!;
    },
    list: async () => (record ? [record] : []),
    getFile: async () => {
      throw new Error('not used');
    },
    recover: async () => record!,
    close: async () => {},
    discard: async () => {
      record = null;
    }
  };
  return {
    api,
    get record() {
      return record;
    },
    hold: (p: Promise<void>) => {
      hold = p;
    },
    seed: (value: TransferRecord, prefix: Uint8Array) => {
      record = structuredClone(value);
      hash = createHash('sha256').update(prefix);
    }
  };
}
async function prepare(
  file: File,
  signal: AbortSignal,
  onProgress: (n: number) => void
): Promise<FileManifest> {
  return {
    protocolVersion: 2,
    transferId: randomUUID(),
    size: file.size,
    fastFingerprint: '0'.repeat(64),
    fullFileSha256: await hashBlobInChunks(file, signal, onProgress),
    integrityBlockSize: 1048576,
    name: file.name,
    mimeType: file.type,
    lastModified: file.lastModified
  };
}
export function fixture(
  options: {
    autoAccept?: boolean;
    latePermit?: boolean;
    noProtocol?: boolean;
    epoch?: string;
    streamingOnly?: boolean;
    maxMessageBytes?: number;
    /** Replaces the receiver's fake storage, e.g. with a real DurableStorage over fakes. */
    receiverStorage?: StoragePort;
    onResumeAvailable?: (files: ResumeAvailableEntry[]) => void;
    onProtocolUnavailable?: (code: string) => void;
  } = {}
) {
  const a = new Channel(),
    b = new Channel();
  a.peer = b;
  b.peer = a;
  a.dropMessages = b.dropMessages = !!options.noProtocol;
  const source = storage(),
    target = storage(),
    offers: FileManifest[] = [];
  const resumeOffers: TransferRecord[] = [];
  let offline = false;
  const receivedBatch: BatchMessage[] = [];
  let sender!: TransferController,
    receiver!: TransferController,
    permit: TransferPermit | undefined,
    authorizations = 0;
  const prep = options.streamingOnly ? undefined : prepare;
  sender = createTransferController({
    channel: a as unknown as RTCDataChannel,
    epoch: options.epoch ?? epoch,
    storage: source.api,
    maxMessageBytes: options.maxMessageBytes,
    authorization: { sessionId, localActorId: actorA, remoteActorId: actorB },
    prepare: prep,
    onResumeOffer: record => resumeOffers.push(record),
    onBatchMessage: message => receivedBatch.push(message),
    authorizeOffer: async transferId => {
      authorizations++;
      if (offline) throw new Error('CONTROL_UNAVAILABLE');
      permit = {
        permitId: randomUUID(),
        sessionId,
        senderId: actorA,
        receiverId: actorB,
        transferId,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      if (!options.latePermit) receiver.onPermit(permit);
      return permit;
    },
    onOffer: () => {},
    onProgress: () => {}
  });
  receiver = createTransferController({
    channel: b as unknown as RTCDataChannel,
    epoch: options.epoch ?? epoch,
    storage: options.receiverStorage ?? target.api,
    maxMessageBytes: options.maxMessageBytes,
    authorization: { sessionId, localActorId: actorB, remoteActorId: actorA },
    prepare: prep,
    authorizeOffer: async transferId => {
      if (offline) throw new Error('CONTROL_UNAVAILABLE');
      const permit = {
        permitId: randomUUID(),
        sessionId,
        senderId: actorB,
        receiverId: actorA,
        transferId,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      sender.onPermit(permit);
      return permit;
    },
    onOffer: manifest => {
      offers.push(manifest);
      if (options.autoAccept !== false) void receiver.accept(manifest.transferId).catch(() => {});
    },
    onProgress: () => {},
    onResumeAvailable: options.onResumeAvailable,
    onProtocolUnavailable: options.onProtocolUnavailable
  });
  controllers.push(sender, receiver);
  return {
    a,
    b,
    sender,
    receiver,
    source,
    target,
    offers,
    resumeOffers,
    receivedBatch,
    goOffline: () => {
      offline = true;
    },
    goOnline: () => {
      offline = false;
    },
    get permit() {
      return permit!;
    },
    get authorizations() {
      return authorizations;
    }
  };
}
export const file = (size: number) =>
  new File([new Uint8Array(size).fill(31)], 'binary.bin', { lastModified: 1 });
