import type { BatchOfferPermit, TransferPermit } from '../pairing/session-types';
import { directoryDestination } from '../storage/directory-destination';
import { exportVerifiedFile } from '../storage/export';
import { openLiveDirectoryExport, type LiveExportHandle } from '../storage/live-export';
import type { StoragePort, TransferRecord } from '../storage/storage-types';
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
  onKeepaliveTimeout?: () => void;
  onProtocolUnavailable?: (code: string) => void;
  onResumeSaveError?: (code: string) => void;
  onResumeSaved?: (transferId: string) => void;
  onResumeAvailable?: (files: ResumeAvailableEntry[]) => void;
  onContinueInterrupted?: (transferId: string) => void | Promise<void>;
}

async function sameDirectory(
  a: FileSystemDirectoryHandle,
  b: FileSystemDirectoryHandle
): Promise<boolean> {
  if (a === b) return true;
  const isSame = Reflect.get(a, 'isSameEntry') as
    ((other: FileSystemHandle) => Promise<boolean>) | undefined;
  return typeof isSame === 'function' ? await isSame.call(a, b).catch(() => false) : false;
}

export function createBatchTransferSession(deps: SessionDependencies) {
  let engine: TransferController;
  const justVerifiedIds = new Set<string>();
  const liveExports = new Map<string, LiveExportHandle>();
  const pendingAborts = new Map<string, Promise<void>>();
  const finalizedLiveExports = new Map<
    string,
    { directory: FileSystemDirectoryHandle; savedName: string }
  >();
  const abortLive = (id: string, live: LiveExportHandle): Promise<void> => {
    const prev = pendingAborts.get(id) ?? Promise.resolve();
    const task = prev
      .catch(() => {})
      .then(() => live.abort())
      .catch(() => {})
      .finally(() => {
        if (pendingAborts.get(id) === task) pendingAborts.delete(id);
      });
    pendingAborts.set(id, task);
    return task;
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
        justVerifiedIds.delete(id);
        finalizedLiveExports.delete(id);
        const live = liveExports.get(id);
        liveExports.delete(id);
        if (live) await live.abort().catch(() => {});
        else if (pendingAborts.has(id)) await pendingAborts.get(id);
        if (engine.progress?.transferId === id) await engine.cancel(keep);
        if (!keep) await deps.storage.discard(id).catch(() => {});
      },
      requestResume: record => engine.requestResume(record),
      async save(id, directory, signal) {
        const skipReverify = justVerifiedIds.delete(id);
        const record = await deps.storage.get(id);
        if (!record) throw new Error('PARTIAL_FILE_MISSING');
        const alreadyCommitted = finalizedLiveExports.get(id);
        if (alreadyCommitted) {
          finalizedLiveExports.delete(id);
          if (directory && (await sameDirectory(alreadyCommitted.directory, directory))) {
            try {
              await deps.storage.markSaved(id, alreadyCommitted.savedName);
              setTimeout(() => void deps.storage.discard(id).catch(() => {}), 60000);
              return alreadyCommitted.savedName;
            } catch (error) {
              finalizedLiveExports.set(id, alreadyCommitted);
              throw error;
            }
          }
        }
        const live = liveExports.get(id);
        liveExports.delete(id);
        if (live) {
          if (directory && (await sameDirectory(live.directory, directory))) {
            try {
              const savedName = await live.finalize(signal);
              finalizedLiveExports.set(id, { directory, savedName });
              await deps.storage.markSaved(id, savedName);
              finalizedLiveExports.delete(id);
              setTimeout(() => void deps.storage.discard(id).catch(() => {}), 60000);
              return savedName;
            } catch (error) {
              const code = error instanceof Error ? error.message : '';
              if (code !== 'LIVE_EXPORT_FALLBACK') throw error;
            }
          } else {
            await live.abort().catch(() => {});
          }
        }
        const outcome = await exportVerifiedFile(
          record,
          deps.storage,
          signal,
          directory ? directoryDestination(directory) : null,
          undefined,
          skipReverify ? { skipReverify: true } : undefined
        );
        if (outcome.kind !== 'saved' && outcome.kind !== 'download-started')
          throw new Error(outcome.kind === 'failed' ? outcome.code : 'EXPORT_CANCELLED');
        const savedName = (await deps.storage.get(id))?.savedFileName ?? record.manifest.name;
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
    onKeepaliveTimeout: deps.onKeepaliveTimeout,
    onProtocolUnavailable: deps.onProtocolUnavailable,
    allowIncomingOffer: manifest => batch.allowsFile(manifest),
    batchPermitIdFor: transferId => batch.activeBatchPermitIdFor(transferId),
    allowIncomingBatchOffer: (manifest, permitId) => batch.allowsBatchFile(manifest, permitId),
    openLiveExport: async (manifest, durableOffset, signal) => {
      const prior = liveExports.get(manifest.transferId);
      liveExports.delete(manifest.transferId);
      if (prior) await prior.abort().catch(() => {});
      const inflight = pendingAborts.get(manifest.transferId);
      if (inflight) await inflight;
      if (signal?.aborted) return null;
      const directory =
        batch.receiveDirectoryFor(manifest) ??
        (durableOffset > 0 ? batch.resumeDirectoryFor(manifest.transferId) : undefined);
      if (!directory) return null;
      const live = await openLiveDirectoryExport(
        directory,
        manifest,
        durableOffset,
        deps.storage,
        signal
      );
      if (!live) return null;
      const tracked: LiveExportHandle = {
        transferId: live.transferId,
        directory: live.directory,
        savedFileName: live.savedFileName,
        enqueueBlock: (bytes, onSettled) => live.enqueueBlock(bytes, onSettled),
        finalize: signal => live.finalize(signal),
        abort: () => {
          if (liveExports.get(manifest.transferId) === tracked) {
            liveExports.delete(manifest.transferId);
          }
          return abortLive(manifest.transferId, live);
        }
      };
      liveExports.set(manifest.transferId, tracked);
      return tracked;
    },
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
      if (progress.stage === 'verified' && engine.currentFile?.direction === 'receive') {
        justVerifiedIds.add(progress.transferId);
      }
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
      for (const live of liveExports.values()) void live.abort().catch(() => {});
      liveExports.clear();
      justVerifiedIds.clear();
      finalizedLiveExports.clear();
      batch.dispose();
      engine.dispose();
    }
  };
}
