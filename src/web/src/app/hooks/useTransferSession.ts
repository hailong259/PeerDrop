import { useCallback, useState } from 'react';
import type { ConnectionState } from '../../features/connection/connection-types';
import type { ConnectionRouteType } from '../../features/connection/route-inspection';
import type { SignalingClient } from '../../features/pairing/signalr-client';
import { canChooseReceiveDirectory } from '../../features/storage/directory-destination';
import type { TransferRecord } from '../../features/storage/storage-types';
import {
  BATCH_MAX_FILES,
  type BatchItem,
  type BatchSnapshot
} from '../../features/transfer/batch-types';
import type { TransferStage } from '../../features/transfer/protocol-types';
import { isTransferActive } from '../../features/transfer/transfer-state';
import type { TransferWorkspaceProps } from '../../features/transfer/TransferWorkspace';
import { mapTransferErrorCode } from '../test-boundary';
import type { ActiveTransport, PairState } from './usePeerConnection';
import { usePreview } from './usePreview';
import { useResumeFlow } from './useResumeFlow';
import { useStorageHistory } from './useStorageHistory';
import { useTransferEngine } from './useTransferEngine';
import { useWakeLock } from './useWakeLock';

interface UseTransferSessionOptions {
  signaling: SignalingClient;
  pair: PairState | null;
  transport: ActiveTransport | null;
  hadTransport: boolean;
  connectionState: ConnectionState;
  cohortRef: { current: string };
  currentRouteRef: { current: ConnectionRouteType };
  maxMessageBytes: () => number;
  onKeepaliveTimeout?: () => void;
}

export function useTransferSession({
  signaling,
  pair,
  transport,
  hadTransport,
  connectionState,
  cohortRef,
  currentRouteRef,
  maxMessageBytes,
  onKeepaliveTimeout
}: UseTransferSessionOptions) {
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const clearPendingFiles = useCallback(() => setPendingFiles([]), []);

  const resume = useResumeFlow();
  const previewState = usePreview();

  const engine = useTransferEngine({
    signaling,
    pair,
    transport,
    cohortRef,
    currentRouteRef,
    maxMessageBytes,
    onClearPendingFiles: clearPendingFiles,
    onSetResumeRequest: resume.setResumeRequest,
    onSetRemoteResumeFiles: resume.setRemoteResumeFiles,
    onSetAutoResumedPercent: resume.setAutoResumedPercent,
    onSetResumeError: resume.setResumeError,
    onSetWrongFileName: resume.setWrongFileName,
    onRemoveRemoteResume: resume.removeRemoteResumeFile,
    onKeepaliveTimeout
  });

  const history = useStorageHistory({
    sessionId: pair?.session.sessionId ?? '',
    progressStage: engine.progress?.stage,
    batchStage: engine.batchSnapshot?.stage,
    lastSaved: engine.lastSaved
  });

  const pairSessionId = pair?.session.sessionId ?? '';
  const pairIsPaired = !!pairSessionId && pair?.session.state === 'paired';
  const [prevPairState, setPrevPairState] = useState<{ sid: string; isPaired: boolean }>({
    sid: pairSessionId,
    isPaired: pairIsPaired
  });
  const [prevTransport, setPrevTransport] = useState<ActiveTransport | null>(transport);

  if (prevPairState.sid !== pairSessionId || prevPairState.isPaired !== pairIsPaired) {
    const prevSid = prevPairState.sid;
    const wasPaired = prevPairState.isPaired;
    setPrevPairState({ sid: pairSessionId, isPaired: pairIsPaired });
    if (!pairIsPaired) {
      setPendingFiles([]);
      resume.setRemoteResumeFiles([]);
      resume.setAutoResumedPercent(null);
      if (wasPaired && prevSid) {
        resume.resetOnTransport();
        engine.resetEngineStates(true);
        previewState.clearPreview();
      }
    } else if (wasPaired && prevSid && prevSid !== pairSessionId) {
      setPendingFiles([]);
      resume.resetOnTransport();
      engine.resetEngineStates(true);
      previewState.clearPreview();
    }
  }

  if (prevTransport !== transport) {
    setPrevTransport(transport);
    if (transport) {
      engine.resetOnTransport();
      resume.resetOnTransport();
    }
  }

  const dataOpen = connectionState === 'connected' && transport?.channel.readyState === 'open';
  const authorizedTransport =
    engine.canOffer &&
    pair?.session.sessionId === transport?.session.sessionId &&
    pair?.actorId === transport?.actorId;
  const batchRunning = engine.batchSnapshot?.stage === 'transferring';
  const peerLabel =
    pair?.actorId === pair?.session.ownerId ? pair?.session.guestLabel : pair?.session.ownerLabel;
  const saved =
    engine.progress &&
    (engine.lastSaved === engine.progress.transferId ||
      engine.batchSnapshot?.entries.some(
        item => item.transferId === engine.progress?.transferId && item.stage === 'saved'
      ));
  const displayProgress =
    engine.progress?.stage === 'verified' && saved
      ? { ...engine.progress, stage: 'saved' as const }
      : engine.progress;
  const hasTransport = !!transport || (pair?.session.state === 'paired' && hadTransport);
  const showTransfer = pair?.session.state === 'paired' && !!(hasTransport || engine.progress);
  const fileActive = isTransferActive(engine.progress);
  const isTransferring = batchRunning || fileActive;
  const hasInterruptedTransfer = isInterrupted(
    engine.progress?.stage,
    isTransferring,
    engine.batchSnapshot,
    history.unfinishedRecords,
    pair
  );
  const keepScreenAwake =
    isTransferring ||
    (pairIsPaired && (connectionState === 'negotiating' || connectionState === 'recovering'));

  useWakeLock(keepScreenAwake, isTransferring);

  const batchWorking =
    showTransfer &&
    !!engine.batchSnapshot &&
    ['authorizing', 'awaiting-consent', 'choosing-directory', 'transferring'].includes(
      engine.batchSnapshot.stage
    );
  const partOfBatch = !!engine.batchSnapshot?.entries.some(
    item => item.transferId === engine.progress?.transferId
  );
  const visibleBatch =
    (batchWorking || !engine.progress || partOfBatch) &&
    !(
      fileActive &&
      !batchWorking &&
      engine.batchSnapshot &&
      ['cancelled', 'rejected'].includes(engine.batchSnapshot.stage)
    )
      ? engine.batchSnapshot
      : null;
  const currentFile = engine.transfer?.currentFile;
  const displayedFile =
    currentFile && currentFile.transferId === engine.progress?.transferId ? currentFile : undefined;
  const currentProgress = batchWorking && !partOfBatch ? null : displayProgress;
  const isPaired = pair?.session.state === 'paired';

  const workspaceProps: TransferWorkspaceProps = {
    paired: isPaired,
    peerName: peerLabel,
    canOffer: !!authorizedTransport && !!dataOpen && !fileActive && !!engine.batch,
    canAuthorizeResume: !!authorizedTransport && !!dataOpen && !!engine.batch,
    canSelect: !!engine.batch && !batchWorking,
    dataOpen: !!dataOpen,
    canChooseDirectory: canChooseReceiveDirectory(),
    pendingFiles,
    onFilesSelected: selection => {
      if (!selection) return;
      const added = Array.from(selection);
      if (pendingFiles.length + added.length > BATCH_MAX_FILES) {
        engine.setStorageError('BATCH_FILE_LIMIT');
        return;
      }
      engine.setStorageError('');
      setPendingFiles(curr => [...curr, ...added]);
    },
    onRemovePendingFile: index => setPendingFiles(curr => curr.filter((_, i) => i !== index)),
    onClearPendingFiles: clearPendingFiles,
    onSendBatch: async () => {
      if (!engine.batch || pendingFiles.length === 0) return;
      engine.setStorageError('');
      const filesToSend = pendingFiles;
      try {
        await engine.batch.offer(filesToSend);
        setPendingFiles([]);
      } catch (err) {
        engine.setStorageError(mapTransferErrorCode(err, 'BATCH_OFFER_FAILED'));
      }
    },
    onSendText: engine.sendText,
    lastReceivedText: engine.lastReceivedText,
    snapshot: visibleBatch,
    progress: currentProgress,
    fileName: partOfBatch ? undefined : displayedFile?.name,
    direction: visibleBatch?.direction ?? displayedFile?.direction,
    resumeRequest: resume.resumeRequest,
    unfinishedRecords: history.unfinishedRecords,
    remoteResumeFiles: resume.remoteResumeFiles,
    isPaused: !!engine.batch?.isPaused || currentProgress?.stage === 'paused',
    autoResumedNotice: resume.autoResumedNotice,
    onAcceptBatch: async () => {
      if (!engine.batch) return;
      engine.setStorageError('');
      try {
        await engine.batch.accept();
      } catch (err) {
        engine.setStorageError(mapTransferErrorCode(err, 'BATCH_FAILED'));
      }
    },
    onRejectBatch: () => engine.batch?.reject(),
    onPause: () => engine.transfer?.pause(),
    onContinue: () => engine.transfer?.continueCurrent(),
    onCancel: async keep => {
      const batchBusy =
        !!engine.batch &&
        !!visibleBatch &&
        !['done', 'cancelled', 'rejected'].includes(visibleBatch.stage);
      if (batchBusy) await engine.batch!.cancel(keep);
      else await engine.transfer?.cancel(keep);
      if (!keep) {
        engine.setBatchSnapshot(null);
        engine.setProgress(null);
      }
    },
    onPreview: (entry: BatchItem) =>
      previewState.openPreview(
        entry,
        visibleBatch?.direction === 'receive',
        engine.batch,
        history.historyStorage,
        engine.setStorageError
      ),
    onRetrySave: () => engine.batch?.retrySave(),
    onResumeQueue: () => engine.batch?.resumeQueue(),
    onStartNew: () => {
      engine.resetEngineStates(false, false);
      resume.setAutoResumedPercent(null);
      resume.dismissResumeError();
    },
    onResumeRecord: record =>
      resume.resumeRecord(record, engine.batch, () => engine.setBatchSnapshot(null)),
    onDiscardRecord: transferId => history.discardRecord(transferId, resume.setResumeError),
    onSelectAndResume: file => resume.selectAndResume(file, engine.transfer),
    onRejectResume: () => resume.rejectResume(engine.transfer),
    resumeError: resume.resumeError,
    wrongFileName: resume.wrongFileName,
    workspaceError: engine.storageError,
    onDismissResumeError: resume.dismissResumeError,
    onDismissWorkspaceError: () => engine.setStorageError('')
  };

  return {
    canOffer: engine.canOffer,
    dataOpen,
    transfer: engine.transfer,
    progress: engine.progress,
    displayProgress,
    batchRunning,
    fileActive,
    peerLabel,
    isPaired,
    preview: previewState.preview,
    setPreview: previewState.setPreview,
    workspaceProps,
    clearBeforePeerClose: engine.clearBeforePeerClose,
    clearOnUserClose: engine.clearOnUserClose,
    hasInterruptedTransfer
  };
}

const RESUMABLE_RECORD_STAGES: readonly string[] = ['transferring', 'paused', 'recovering'];

/**
 * Whether a transfer is waiting to resume, which selects the fast reconnect backoff. Only consulted
 * after the peer connection failed, so a transfer still marked active at that point counts too: its
 * channel is gone even if the close event has not reached the engine yet.
 */
function isInterrupted(
  progressStage: TransferStage | undefined,
  transferActive: boolean,
  batch: BatchSnapshot | null | undefined,
  records: readonly TransferRecord[],
  pair: PairState | null
): boolean {
  if (transferActive || progressStage === 'paused' || progressStage === 'recovering') return true;
  if (batch && (batch.stage === 'stopped' || batch.stage === 'transferring')) {
    const current = batch.entries[batch.currentIndex];
    if (current && (current.stage === 'queued' || current.stage === 'transferring')) return true;
  }
  if (!pair) return false;
  const { session, actorId } = pair;
  const remoteActorId = actorId === session.ownerId ? session.guestId : session.ownerId;
  if (!remoteActorId) return false;
  // Same rule as `selectAutoResumeCandidate`, inlined so `auto-resume.ts` stays out of the main bundle.
  return records.some(
    record =>
      record.remoteActorId === remoteActorId &&
      RESUMABLE_RECORD_STAGES.includes(record.stage) &&
      record.checkpoint.durableOffset < record.manifest.size
  );
}
