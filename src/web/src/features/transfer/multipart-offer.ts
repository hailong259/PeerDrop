import { serializeBatchMessage } from './batch-protocol';
import { BATCH_MAX_FILES, type BatchEntry, type BatchMessage } from './batch-types';

type Offer = Extract<BatchMessage, { type: 'BATCH_OFFER' }>;
type OfferStart = Extract<BatchMessage, { type: 'BATCH_OFFER_START' }>;
type OfferPart = Extract<BatchMessage, { type: 'BATCH_OFFER_PART' }>;
type OfferCommit = Extract<BatchMessage, { type: 'BATCH_OFFER_COMMIT' }>;

interface PendingMultipart {
  batchId: string;
  permitId: string;
  totalFiles: number;
  totalBytes: number;
  partsCount: number;
  parts: Map<number, BatchEntry[]>;
}

const SINGLE_OFFER_LIMIT = 32;
const MULTIPART_CHUNK_SIZE = 50;

export function sendBatchOfferPayload(params: {
  epoch: string;
  batchId: string;
  permitId: string;
  entries: BatchEntry[];
  totalBytes: number;
  maxMessageBytes: number;
  send: (message: BatchMessage) => void;
}): void {
  const { epoch, batchId, permitId, entries, totalBytes, maxMessageBytes, send } = params;
  if (entries.length <= SINGLE_OFFER_LIMIT) {
    const offer: Offer = {
      type: 'BATCH_OFFER',
      epoch,
      batchId,
      permitId,
      entries
    };
    serializeBatchMessage(offer, maxMessageBytes);
    send(offer);
    return;
  }

  const partsCount = Math.ceil(entries.length / MULTIPART_CHUNK_SIZE);
  send({
    type: 'BATCH_OFFER_START',
    epoch,
    batchId,
    permitId,
    totalFiles: entries.length,
    totalBytes,
    partsCount
  });
  for (let i = 0; i < partsCount; i++) {
    const slice = entries.slice(i * MULTIPART_CHUNK_SIZE, (i + 1) * MULTIPART_CHUNK_SIZE);
    send({
      type: 'BATCH_OFFER_PART',
      epoch,
      batchId,
      partIndex: i,
      entries: slice
    });
  }
  send({ type: 'BATCH_OFFER_COMMIT', epoch, batchId });
}

export class MultipartOfferAssembler {
  private pending?: PendingMultipart;

  reset(): void {
    this.pending = undefined;
  }

  handleStart(message: OfferStart): void {
    if (
      !Number.isInteger(message.totalFiles) ||
      message.totalFiles < 1 ||
      message.totalFiles > BATCH_MAX_FILES ||
      !Number.isInteger(message.partsCount) ||
      message.partsCount < 1 ||
      message.partsCount > BATCH_MAX_FILES ||
      message.partsCount > message.totalFiles ||
      !Number.isSafeInteger(message.totalBytes) ||
      message.totalBytes < 0
    ) {
      return;
    }

    this.pending = {
      batchId: message.batchId,
      permitId: message.permitId,
      totalFiles: message.totalFiles,
      totalBytes: message.totalBytes,
      partsCount: message.partsCount,
      parts: new Map()
    };
  }

  handlePart(message: OfferPart): void {
    const mp = this.pending;
    if (mp?.batchId !== message.batchId) return;

    if (
      !Number.isInteger(message.partIndex) ||
      message.partIndex < 0 ||
      message.partIndex >= mp.partsCount ||
      mp.parts.has(message.partIndex) ||
      message.entries.length < 1
    ) {
      this.pending = undefined;
      return;
    }

    let accumulated = message.entries.length;
    for (const existing of mp.parts.values()) {
      accumulated += existing.length;
    }
    if (accumulated > mp.totalFiles) {
      this.pending = undefined;
      return;
    }

    mp.parts.set(message.partIndex, message.entries);
  }

  handleCommit(message: OfferCommit): Offer | null {
    if (this.pending?.batchId !== message.batchId) return null;
    const mp = this.pending;
    this.pending = undefined;

    if (mp.parts.size !== mp.partsCount) return null;

    const allEntries: BatchEntry[] = [];
    const seenIds = new Set<string>();
    let totalBytes = 0;

    for (let i = 0; i < mp.partsCount; i++) {
      const part = mp.parts.get(i);
      if (!part || part.length === 0) return null;
      for (const entry of part) {
        if (seenIds.has(entry.transferId) || !Number.isSafeInteger(entry.size) || entry.size < 0) {
          return null;
        }
        seenIds.add(entry.transferId);
        totalBytes += entry.size;
        if (!Number.isSafeInteger(totalBytes)) return null;
        allEntries.push(entry);
      }
    }

    if (
      allEntries.length < 1 ||
      allEntries.length > BATCH_MAX_FILES ||
      allEntries.length !== mp.totalFiles ||
      totalBytes !== mp.totalBytes
    ) {
      return null;
    }

    return {
      type: 'BATCH_OFFER',
      epoch: message.epoch,
      batchId: message.batchId,
      permitId: mp.permitId,
      entries: allEntries
    };
  }
}
