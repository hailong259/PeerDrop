import { useEffect, useRef, useState } from 'react';
import type { BatchItem, BatchSnapshot, BatchStage } from './batch-types';
import type { TransferProgress, TransferStage } from './protocol-types';
import {
  calculateBatchEtaSeconds,
  calculateBatchProgress,
  formatFolderName,
  getBatchItemLabel,
  getBatchStageLabel
} from './batch-ui-helpers';
import { formatBytes, formatEtaText, formatUserStageLabel } from './progress';
import { clampedResumePercent, formatFriendlyError } from './resume-errors';
import { canPreviewMedia } from '../storage/media-preview';

interface Props {
  snapshot: BatchSnapshot | null;
  progress: TransferProgress | null;
  fileName?: string;
  direction?: 'send' | 'receive';
  peerName?: string;
  isPaused: boolean;
  canOffer?: boolean;
  dataOpen?: boolean;
  canChooseDirectory?: boolean;
  autoResumedNotice?: string | null;
  errorCode?: string;
  onPause: () => void;
  onContinue: () => void;
  onCancel: (keepPartial: boolean) => Promise<void>;
  onPreview?: (entry: BatchItem) => void | Promise<void>;
  onOpenFolder?: () => void | Promise<void>;
  onRetrySave?: () => void | Promise<void>;
  onResumeQueue?: () => void | Promise<void>;
  onStartNew?: () => void;
}

export interface CardStageInput {
  snapshot: BatchSnapshot | null;
  progress: TransferProgress | null;
  isSend: boolean;
  isPaused: boolean;
  hasError?: boolean;
}

export interface CardStageState {
  isDone: boolean;
  isStopped: boolean;
  isCancelled: boolean;
  effectiveStage: TransferStage;
  waitingForSenderResume: boolean;
  paused: boolean;
  activeStage: boolean;
  canPauseOrResume: boolean;
  canCancel: boolean;
  canStartNew: boolean;
  cardDataStage: string;
}

export type CancelActionDecision =
  | { type: 'execute'; keepPartial: boolean }
  | { type: 'confirm' };

const COLLAPSE_THRESHOLD = 4;

function mapBatchStageToTransferStage(stage: BatchStage): TransferStage {
  switch (stage) {
    case 'done':
      return 'saved';
    case 'cancelled':
    case 'rejected':
      return 'cancelled';
    case 'stopped':
      return 'failed';
    case 'authorizing':
      return 'preparing';
    case 'awaiting-consent':
    case 'choosing-directory':
      return 'awaiting-consent';
    case 'transferring':
      return 'transferring';
  }
}

/** Derives normalized stage, pause, and action eligibility flags for ActiveTransferCard. */
export function resolveCardStageState({ snapshot, progress, isSend, isPaused, hasError }: CardStageInput): CardStageState {
  const effectiveStage: TransferStage = progress?.stage
    ?? (snapshot ? mapBatchStageToTransferStage(snapshot.stage) : 'transferring');

  const isDone = snapshot
    ? snapshot.stage === 'done'
    : (progress?.stage === 'saved' || (isSend && progress?.stage === 'verified'));
  const isStopped = snapshot
    ? snapshot.stage === 'stopped'
    : progress?.stage === 'failed';
  const isCancelled = snapshot
    ? (snapshot.stage === 'cancelled' || snapshot.stage === 'rejected')
    : progress?.stage === 'cancelled';

  const waitingForSenderResume = !isSend
    && progress?.stage === 'awaiting-consent'
    && (!snapshot || snapshot.stage === 'transferring');

  const paused = !isDone && !isCancelled && !isStopped && (isPaused || effectiveStage === 'paused');
  const activeStage = !isDone && !isCancelled && !isStopped && !paused && !waitingForSenderResume
    && effectiveStage === 'transferring';

  const canPauseOrResume = !isDone && !isCancelled && !isStopped && !waitingForSenderResume
    && ['transferring', 'paused'].includes(effectiveStage)
    && (!snapshot || snapshot.stage === 'transferring');

  const isStandaloneVerified = !snapshot && effectiveStage === 'verified';
  const canCancel = !isDone && !isCancelled && !isStandaloneVerified
    && ((!isStopped && effectiveStage !== 'exporting') || (!!snapshot && isStopped));
  const canStartNew = isDone || isCancelled || (!snapshot && isStopped) || (isStandaloneVerified && !!hasError);
  const cardDataStage = paused ? 'paused' : (snapshot?.stage ?? effectiveStage);

  return {
    isDone,
    isStopped,
    isCancelled,
    effectiveStage,
    waitingForSenderResume,
    paused,
    activeStage,
    canPauseOrResume,
    canCancel,
    canStartNew,
    cardDataStage
  };
}

/** Decides whether clicking Cancel immediately executes (preserving partial when waiting for sender resume) or opens inline confirmation. */
export function decideCancelAction(waitingForSenderResume: boolean, hasProgress: boolean): CancelActionDecision {
  if (waitingForSenderResume) {
    return { type: 'execute', keepPartial: hasProgress };
  }
  if (!hasProgress) {
    return { type: 'execute', keepPartial: false };
  }
  return { type: 'confirm' };
}

function visibleSlice(entries: BatchItem[], currentIndex: number, expanded: boolean): BatchItem[] {
  if (expanded || entries.length <= COLLAPSE_THRESHOLD) return entries;
  const safeIndex = Number.isFinite(currentIndex) ? currentIndex : 0;
  const start = Math.max(0, Math.min(safeIndex - 1, entries.length - COLLAPSE_THRESHOLD));
  return entries.slice(start, start + COLLAPSE_THRESHOLD);
}

/** Unified active transfer card with a single progress bar, inline cancel confirmation, and collapsible batch list. */
export function ActiveTransferCard({
  snapshot,
  progress,
  fileName,
  direction,
  peerName,
  isPaused,
  canOffer = true,
  dataOpen = true,
  canChooseDirectory = false,
  autoResumedNotice,
  errorCode,
  onPause,
  onContinue,
  onCancel,
  onPreview,
  onOpenFolder,
  onRetrySave,
  onResumeQueue,
  onStartNew
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [actionError, setActionError] = useState('');
  const actionLockRef = useRef(false);

  const isBatch = !!snapshot && snapshot.entries.length > 1;
  const effectiveDirection = snapshot?.direction ?? direction ?? 'receive';
  const isSend = effectiveDirection === 'send';
  const reasonCode = snapshot?.reason === 'USER_CANCELLED' || (!isSend && snapshot?.reason === 'USER_REJECTED')
    ? undefined
    : snapshot?.reason;
  const finalCode = actionError || errorCode || reasonCode;

  const {
    isDone,
    isStopped,
    isCancelled,
    effectiveStage,
    waitingForSenderResume,
    paused,
    activeStage,
    canPauseOrResume,
    canCancel,
    canStartNew,
    cardDataStage
  } = resolveCardStageState({ snapshot, progress, isSend, isPaused, hasError: Boolean(finalCode) });

  const transferKey = snapshot?.batchId ?? progress?.transferId ?? null;

  useEffect(() => {
    if (!canCancel) {
      setCancelConfirm(false);
    }
  }, [canCancel]);

  useEffect(() => {
    setCancelConfirm(false);
    setExpanded(false);
    setActionError('');
  }, [transferKey]);

  useEffect(() => {
    if (isDone) {
      setActionError('');
    }
  }, [isDone]);

  const batchCalc = snapshot ? calculateBatchProgress(snapshot) : null;
  const rawTotalBytes = batchCalc ? batchCalc.totalBytes : (progress?.totalBytes ?? 0);
  const totalBytes = Number.isFinite(rawTotalBytes) && rawTotalBytes > 0 ? rawTotalBytes : 0;
  const rawCompletedBytes = batchCalc ? batchCalc.completedBytes : (progress?.bytesReceived ?? 0);
  const clampedRawCompleted = Number.isFinite(rawCompletedBytes) && rawCompletedBytes > 0 ? rawCompletedBytes : 0;
  const completedBytes = !batchCalc && totalBytes > 0
    ? Math.min(totalBytes, clampedRawCompleted)
    : clampedRawCompleted;
  const rawPercent = batchCalc
    ? batchCalc.percent
    : (isDone ? 100 : (totalBytes > 0 ? Math.round((completedBytes / totalBytes) * 100) : 0));
  const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(100, rawPercent)) : (isDone ? 100 : 0);

  const statusStage = paused && effectiveStage === 'transferring' ? 'paused' : effectiveStage;
  const speedBps = activeStage
    && progress?.bytesPerSecond !== null
    && progress?.bytesPerSecond !== undefined
    && Number.isFinite(progress.bytesPerSecond)
    && progress.bytesPerSecond >= 0
    ? progress.bytesPerSecond
    : null;
  const etaSec = isBatch
    ? calculateBatchEtaSeconds(completedBytes, totalBytes, speedBps)
    : (activeStage ? (progress?.etaSeconds ?? null) : null);

  const doneCount = snapshot ? snapshot.entries.filter(e => e.stage === 'saved').length : (isDone ? 1 : 0);
  const totalCount = snapshot ? snapshot.entries.length : 1;
  const singleEntry = snapshot?.entries.length === 1 ? snapshot.entries[0] : undefined;
  const primaryTitle = isBatch
    ? `${formatBytes(completedBytes)} / ${formatBytes(totalBytes)}`
    : (singleEntry?.name ?? fileName ?? 'Tệp đang truyền');

  const statusHeadline = waitingForSenderResume
    ? `⏳ Đang chờ ${peerName || 'thiết bị gửi'} chọn lại file...`
    : snapshot && (isDone || isStopped || isCancelled || snapshot.stage !== 'transferring')
      ? getBatchStageLabel(snapshot.stage, isSend)
      : isBatch
        ? (paused
            ? `⏸ Đang tạm dừng · ${doneCount} / ${totalCount} file`
            : `${isSend ? '⬆ Đang gửi' : '⬇ Đang nhận'} · ${doneCount} / ${totalCount} file`)
        : `${isSend ? '⬆' : '⬇'} ${formatUserStageLabel(statusStage, isSend)}`;

  const currentItem = snapshot && Number.isInteger(snapshot.currentIndex)
    ? snapshot.entries[snapshot.currentIndex]
    : undefined;
  const receiverRetry = !isSend && snapshot?.stage === 'stopped' && currentItem?.progress?.stage === 'verified';
  const senderResumeQueue = isSend && snapshot?.stage === 'stopped' && currentItem?.progress?.stage !== 'verified';
  const hasProgress = completedBytes > 0 || (Number.isFinite(progress?.durableOffset) && (progress?.durableOffset ?? 0) > 0);

  const displayedEntries = snapshot && isBatch ? visibleSlice(snapshot.entries, snapshot.currentIndex, expanded) : [];

  const runLockedAction = async (
    action: () => void | Promise<void>,
    fallbackCode = 'BATCH_FAILED',
    onSuccess?: () => void
  ) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setActionError('');
    setBusyAction(true);
    try {
      await action();
      onSuccess?.();
    } catch (failure) {
      const code = (failure as { name?: string } | null)?.name === 'NotAllowedError'
        ? 'DIRECTORY_PERMISSION_DENIED'
        : failure instanceof Error && failure.message
          ? failure.message
          : fallbackCode;
      setActionError(code);
    } finally {
      actionLockRef.current = false;
      setBusyAction(false);
    }
  };

  const runLockedCancel = (keepPartial: boolean) => {
    void runLockedAction(() => onCancel(keepPartial), 'BATCH_FAILED', () => {
      setCancelConfirm(false);
    });
  };

  const handleCancelClick = () => {
    if (actionLockRef.current) return;
    const decision = decideCancelAction(waitingForSenderResume, hasProgress);
    if (decision.type === 'execute') {
      runLockedCancel(decision.keepPartial);
      return;
    }
    setCancelConfirm(true);
  };

  const showRetrySaveButton = !!(receiverRetry && onRetrySave);
  const showResumeQueueButton = !!(senderResumeQueue && onResumeQueue);
  const showOpenFolderButton = !!(isDone && !isSend && canChooseDirectory && snapshot?.folderName && onOpenFolder);
  const showStartNewButton = !!(canStartNew && onStartNew);
  const hasActionButtons = canPauseOrResume || canCancel || showRetrySaveButton || showResumeQueueButton || showOpenFolderButton || showStartNewButton;

  return (
    <section className="card active-transfer-card" data-testid="active-transfer-card" data-stage={cardDataStage}>
      {autoResumedNotice && !waitingForSenderResume && (
        <div className="auto-resumed-banner" role="status">
          {`✓ ${autoResumedNotice}`}
        </div>
      )}

      <div
        className="transfer-card-header"
        data-testid="transfer-counters"
        data-queued={Number.isFinite(progress?.bytesQueued) ? progress!.bytesQueued : 0}
        data-received={Number.isFinite(progress?.bytesReceived) ? progress!.bytesReceived : completedBytes}
        data-durable={Number.isFinite(progress?.durableOffset) ? progress!.durableOffset : 0}
        data-total={Number.isFinite(progress?.totalBytes) ? progress!.totalBytes : totalBytes}
      >
        <div className="transfer-card-titles">
          <span
            className={`transfer-headline stage-${isDone ? 'done' : isCancelled ? 'cancelled' : paused || isStopped ? 'warn' : 'active'}`}
            data-testid={snapshot ? 'batch-stage' : 'transfer-stage'}
            data-stage={snapshot ? snapshot.stage : effectiveStage}
          >
            {statusHeadline}
          </span>
          <h2 className="filename transfer-primary-title" data-testid={isBatch ? 'batch-progress' : 'active-file-name'}>
            {isBatch && isDone
              ? `${doneCount}/${totalCount} ${isSend ? 'file đã gửi' : 'file đã nhận'} · ${formatBytes(totalBytes)}`
              : primaryTitle}
          </h2>
          {!isBatch && (
            <p className="transfer-sub-meta">
              {`${formatBytes(completedBytes)} / ${formatBytes(totalBytes)}${snapshot?.folderName && !isSend ? ` · Lưu tại: ${formatFolderName(snapshot.folderName)}` : ''}`}
            </p>
          )}
          {isBatch && snapshot?.folderName && !isSend && (
            <p className="transfer-sub-meta">{`Lưu tại: ${formatFolderName(snapshot.folderName)}`}</p>
          )}
        </div>
        <div className="transfer-percent-badge" aria-hidden="true">
          {`${percent}%`}
        </div>
      </div>

      {/* Single unified progress bar */}
      <progress
        className={`unified-progress-bar ${isDone ? 'bar-done' : isCancelled ? 'bar-cancelled' : paused || isStopped ? 'bar-paused' : ''}`}
        data-testid="batch-overall-progress"
        aria-label={isSend ? 'Tiến trình gửi' : 'Tiến trình nhận'}
        value={percent}
        max={100}
      />

      {/* Live rate / plain status */}
      <div className="transfer-rate-row">
        <span>
          {waitingForSenderResume
            ? `Đã giữ an toàn ${formatBytes(completedBytes)}. Tự động tải tiếp ngay khi máy kia chọn lại file.`
            : speedBps !== null && speedBps > 0
              ? `⚡ ${formatBytes(speedBps)}/s`
              : paused
                ? 'Tốc độ: —'
                : formatUserStageLabel(statusStage, isSend)}
        </span>
        {!waitingForSenderResume && (
          <span data-testid="eta">
            {activeStage ? formatEtaText(etaSec) : paused ? 'Đang tạm dừng' : ''}
          </span>
        )}
      </div>

      {/* Multi-file compact list (NO nested mini progress bars, NO auto-cleaned badge) */}
      {isBatch && snapshot && (
        <>
          <ul className="compact-batch-list">
            {displayedEntries.map(entry => {
              const isCurrent = entry.stage === 'transferring';
              const entryPct = entry.progress
                ? clampedResumePercent(entry.progress.bytesReceived, entry.size)
                : 0;
              const icon = entry.stage === 'saved' ? '✅'
                : entry.stage === 'failed' ? '⚠️'
                : entry.stage === 'saving' || entry.stage === 'verified' ? '💾'
                : isCurrent ? '🔵' : '⚪';
              return (
                <li key={entry.transferId} className={isCurrent ? 'item-current' : undefined}>
                  <div className="compact-item-left">
                    <span aria-hidden="true">{icon}</span>
                    <span className="filename" data-testid={!isSend ? 'incoming-name' : undefined}>{entry.name}</span>
                    <small>{formatBytes(entry.size)}</small>
                  </div>
                  <div className="compact-item-right">
                    <span className={`batch-item-state item-stage-${entry.stage}`}>
                      {isCurrent ? `${entryPct}%` : getBatchItemLabel(entry.stage, isSend)}
                    </span>
                    {entry.stage === 'saved' && onPreview && canPreviewMedia('', entry.name) && (
                      <button
                        type="button"
                        className="secondary preview-btn"
                        data-testid="preview-button"
                        aria-label={`Xem ${entry.name}`}
                        disabled={busyAction}
                        onClick={() => void runLockedAction(() => onPreview(entry))}
                      >
                        👁 Xem
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {snapshot.entries.length > COLLAPSE_THRESHOLD && (
            <button
              type="button"
              className="text-link-btn"
              aria-expanded={expanded}
              onClick={() => setExpanded(prev => !prev)}
            >
              {expanded ? 'Thu gọn danh sách ▴' : `Xem tất cả ${snapshot.entries.length} file ▾`}
            </button>
          )}
        </>
      )}

      {/* Single-file preview when done */}
      {!isBatch && isDone && singleEntry?.stage === 'saved' && onPreview && canPreviewMedia('', singleEntry.name) && (
        <div className="actions">
          <button
            type="button"
            className="secondary preview-btn"
            data-testid="preview-button"
            disabled={busyAction}
            onClick={() => void runLockedAction(() => onPreview(singleEntry))}
          >
            👁 Xem trước
          </button>
        </div>
      )}

      {/* Inline smart cancel confirmation */}
      {cancelConfirm && canCancel ? (
        <div className="cancel-confirm-box" role="group" aria-label="Xác nhận hủy">
          <p className="cancel-confirm-title">Dừng truyền giữa chừng?</p>
          <p className="cancel-confirm-desc">
            {`Đã truyền được ${percent}%. Bạn có muốn giữ phần đã nhận để tải tiếp lần sau không?`}
          </p>
          <div className="actions">
            <button type="button" disabled={busyAction} onClick={() => runLockedCancel(true)}>
              Dừng &amp; giữ phần tải dở
            </button>
            <button type="button" className="secondary danger-btn" disabled={busyAction} onClick={() => runLockedCancel(false)}>
              Hủy và xóa hẳn
            </button>
            <button type="button" className="secondary" disabled={busyAction} onClick={() => setCancelConfirm(false)}>
              Quay lại
            </button>
          </div>
        </div>
      ) : hasActionButtons ? (
        <div className="actions transfer-card-actions">
          {canPauseOrResume && (
            <button
              type="button"
              className="secondary"
              disabled={!dataOpen || busyAction}
              onClick={paused ? onContinue : onPause}
            >
              {paused ? '▶ Tiếp tục' : '⏸ Tạm dừng'}
            </button>
          )}
          {canCancel && (
            <button type="button" className="secondary danger-btn" disabled={busyAction} onClick={handleCancelClick}>
              {waitingForSenderResume ? 'Hủy tải tiếp' : 'Hủy'}
            </button>
          )}
          {showRetrySaveButton && (
            <button type="button" disabled={busyAction} onClick={() => void runLockedAction(onRetrySave!, 'DIRECTORY_PICK_FAILED')}>
              Chọn lại thư mục &amp; lưu
            </button>
          )}
          {showResumeQueueButton && (
            <button type="button" disabled={!canOffer || busyAction} onClick={() => void runLockedAction(onResumeQueue!)}>
              Tiếp tục lượt gửi
            </button>
          )}
          {showOpenFolderButton && (
            <button type="button" className="secondary" disabled={busyAction} onClick={() => void runLockedAction(onOpenFolder!, 'DIRECTORY_PICK_FAILED')}>
              📂 Mở thư mục lưu
            </button>
          )}
          {showStartNewButton && (
            <button type="button" disabled={busyAction} onClick={onStartNew}>
              Gửi hoặc nhận lượt mới
            </button>
          )}
        </div>
      ) : null}

      {finalCode && (
        <p className="error" role="alert" data-error-code={finalCode}>
          {formatFriendlyError(finalCode)}
        </p>
      )}
    </section>
  );
}
