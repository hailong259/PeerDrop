import type { BatchOfferPermit, TransferPermit } from '../pairing/session-types';
import { directoryDestination } from '../storage/directory-destination';
import { exportVerifiedFile } from '../storage/export';
import type { StoragePort, TransferRecord } from '../storage/storage-types';
import { batchKvStore } from '../storage/batch-kv';
import { createBatchController, type BatchDependencies } from './batch-controller';
import type { BatchSnapshot } from './batch-types';
import type { ResumeAvailableEntry, TransferProgress } from './protocol-types';
import type { TextMessage } from './text-protocol';
import { createTransferController, type TransferController } from './transfer-controller';

interface SessionDependencies {
  channel: RTCDataChannel;
  epoch: string;
  identity: BatchDependencies['identity'];
  storage: StoragePort;
  maxMessageBytes: number;
  chooseDirectory: BatchDependencies['chooseDirectory'];
  canChooseDirectory: BatchDependencies['canChooseDirectory'];
  canAuthorize: () => boolean;
  authorizeFile: (transferId: string) => Promise<TransferPermit>;
  authorizeBatch: (batchId: string) => Promise<BatchOfferPermit>;
  onBatchState?: (snapshot: BatchSnapshot) => void;
  onProgress?: (progress: TransferProgress) => void;
  onResumeOffer?: (record: TransferRecord) => void;
  onTextMessage?: (message: TextMessage) => void;
  getRoute?: () => 'LAN' | 'P2P' | 'TURN';
  onProtocolUnavailable?: (code: string) => void;
  onResumeSaveError?: (code: string) => void;
  onResumeSaved?: (transferId: string) => void;
  onResumeAvailable?: (files: ResumeAvailableEntry[]) => void;
  onContinueInterrupted?: (transferId: string) => void | Promise<void>;
}

export function createBatchTransferSession(deps: SessionDependencies) {
  let engine: TransferController;
  let savedBatchId: string | null = null;
  let kvChain = Promise.resolve();
  const enqueueKv = (op: () => Promise<void>) => {
    kvChain = kvChain.then(op).catch(() => {});
  };
  const batch = createBatchController({
    epoch: deps.epoch,
    identity: deps.identity,
    send: message => engine.sendBatch(message),
    maxMessageBytes: () => engine.protocolMessageLimit,
    waitForProtocol: () => engine.waitForProtocol(),
    canAuthorize: deps.canAuthorize,
    authorizeBatchOffer: deps.authorizeBatch,
    chooseDirectory: deps.chooseDirectory,
    canChooseDirectory: deps.canChooseDirectory,
    onState: snapshot => {
      if (snapshot.stage === 'transferring' && savedBatchId !== snapshot.batchId) {
        savedBatchId = snapshot.batchId;
        enqueueKv(() =>
          batchKvStore.saveBatchSession({
            batchId: snapshot.batchId,
            role: snapshot.direction === 'send' ? 'sender' : 'receiver',
            folderName: snapshot.folderName,
            completedIndices: snapshot.entries
              .map((e, idx) => (e.stage === 'saved' ? idx : -1))
              .filter(idx => idx >= 0),
            files: snapshot.entries.map((e, index) => ({
              index,
              transferId: e.transferId,
              name: e.name,
              size: e.size,
              status:
                e.stage === 'saved'
                  ? 'saved'
                  : e.stage === 'failed'
                    ? 'failed'
                    : e.stage === 'transferring'
                      ? 'transferring'
                      : 'pending'
            })),
            updatedAt: Date.now()
          })
        );
      } else if (['done', 'cancelled', 'rejected'].includes(snapshot.stage)) {
        enqueueKv(() => batchKvStore.removeBatchSession(snapshot.batchId));
      }
      deps.onBatchState?.(snapshot);
    },
    onResumeSaveError: deps.onResumeSaveError,
    onResumeSaved: deps.onResumeSaved,
    onContinueInterrupted: deps.onContinueInterrupted,
    getRoute: deps.getRoute,
    allowMobileFallback: true,
    file: {
      start: (file, id) => engine.offer(file, id),
      async cancel(id, keep) {
        if (engine.progress?.transferId === id) await engine.cancel(keep);
        if (!keep) await deps.storage.discard(id).catch(() => {});
      },
      requestResume: record => engine.requestResume(record),
      async save(id, directory, signal) {
        const record = await deps.storage.get(id);
        if (!record) throw new Error('PARTIAL_FILE_MISSING');
        const outcome = await exportVerifiedFile(
          record,
          deps.storage,
          signal,
          directory ? directoryDestination(directory) : null
        );
        if (outcome.kind !== 'saved' && outcome.kind !== 'download-started')
          throw new Error(outcome.kind === 'failed' ? outcome.code : 'EXPORT_CANCELLED');
        const savedName = (await deps.storage.get(id))?.savedFileName ?? record.manifest.name;
        const currentBatch = batch.snapshot;
        if (
          currentBatch &&
          !['done', 'cancelled', 'rejected'].includes(currentBatch.stage) &&
          currentBatch.entries[currentBatch.currentIndex]?.transferId === id
        ) {
          const batchId = currentBatch.batchId,
            fileIndex = currentBatch.currentIndex;
          enqueueKv(() => batchKvStore.markFileCompleted(batchId, fileIndex));
        }
        return savedName;
      }
    }
  });
  engine = createTransferController({
    channel: deps.channel,
    epoch: deps.epoch,
    storage: deps.storage,
    maxMessageBytes: deps.maxMessageBytes,
    authorization: deps.identity,
    canAuthorize: deps.canAuthorize,
    authorizeOffer: deps.authorizeFile,
    onBatchMessage: message => batch.onControl(message),
    onTextMessage: deps.onTextMessage,
    getRoute: deps.getRoute,
    onProtocolUnavailable: deps.onProtocolUnavailable,
    allowIncomingOffer: manifest => batch.allowsFile(manifest),
    onOffer: manifest => {
      void (async () => {
        const directory = batch.receiveDirectoryFor(manifest);
        if (!directory) {
          if (deps.canChooseDirectory()) {
            engine.reject(manifest.transferId, 'BATCH_CONSENT_REQUIRED');
            return;
          }
          await engine.accept(manifest.transferId);
          return;
        }
        const query = Reflect.get(directory, 'queryPermission') as
          ((opts: { mode: 'readwrite' }) => Promise<PermissionState>) | undefined;
        if (query && (await query.call(directory, { mode: 'readwrite' })) !== 'granted') {
          engine.reject(manifest.transferId, 'DIRECTORY_PERMISSION_DENIED');
          return;
        }
        await engine.accept(manifest.transferId);
      })().catch(() => {
        try {
          engine.reject(manifest.transferId, 'DIRECTORY_PERMISSION_DENIED');
        } catch {}
      });
    },
    onProgress: progress => {
      batch.onFileProgress(progress);
      deps.onProgress?.(progress);
    },
    onResumeOffer: record => {
      batch.onResumeOffer(record);
      deps.onResumeOffer?.(record);
    },
    onResumeAvailable: deps.onResumeAvailable
  });
  return {
    batch,
    engine,
    dispose: () => {
      batch.dispose();
      engine.dispose();
    }
  };
}
