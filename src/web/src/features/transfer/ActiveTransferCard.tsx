import { useState } from 'react';
import type { BatchItem, BatchSnapshot } from './batch-types';
import type { TransferProgress } from './protocol-types';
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
  onPreview?: (entry: BatchItem) => void;
  onOpenFolder?: () => void;
  onRetrySave?: () => void;
  onResumeQueue?: () => void;
  onStartNew?: () => void;
}

const COLLAPSE_THRESHOLD = 4;

function visibleSlice(entries: BatchItem[], currentIndex: number, expanded: boolean): BatchItem[] {
  if (expanded || entries.length <= COLLAPSE_THRESHOLD) return entries;
  const start = Math.max(0, Math.min(currentIndex - 1, entries.length - COLLAPSE_THRESHOLD));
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
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  const isBatch = !!snapshot && snapshot.entries.length > 1;
  const effectiveDirection = snapshot?.direction ?? direction ?? 'receive';
  const isSend = effectiveDirection === 'send';
  const isDone = snapshot?.stage === 'done' || (!snapshot && (progress?.stage === 'saved' || progress?.stage === 'verified'));
  const isStopped = snapshot?.stage === 'stopped' || progress?.stage === 'failed';
  const isCancelled = snapshot?.stage === 'cancelled' || snapshot?.stage === 'rejected' || progress?.stage === 'cancelled';

  const batchCalc = snapshot ? calculateBatchProgress(snapshot) : null;
  const rawTotalBytes = batchCalc ? batchCalc.totalBytes : (progress?.totalBytes ?? 0);
  const totalBytes = Number.isFinite(rawTotalBytes) && rawTotalBytes > 0 ? rawTotalBytes : 0;
  const rawCompletedBytes = batchCalc ? batchCalc.completedBytes : (progress?.bytesReceived ?? 0);
  const completedBytes = Number.isFinite(rawCompletedBytes) && rawCompletedBytes > 0 ? rawCompletedBytes : 0;
  const rawPercent = batchCalc
    ? batchCalc.percent
    : (totalBytes > 0 ? Math.round((completedBytes / totalBytes) * 100) : (isDone ? 100 : 0));
  const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(100, rawPercent)) : (isDone ? 100 : 0);

  const effectiveStage = progress?.stage ?? (snapshot?.stage === 'done' ? 'saved' : 'transferring');
  const paused = isPaused || effectiveStage === 'paused';
  const statusStage = paused && effectiveStage === 'transferring' ? 'paused' : effectiveStage;
  const waitingForSenderResume = !snapshot && !isSend && progress?.stage === 'awaiting-consent';
  const activeStage = effectiveStage === 'transferring' && !paused;
  const speedBps = activeStage && progress?.bytesPerSecond !== null && progress?.bytesPerSecond !== undefined && Number.isFinite(progress.bytesPerSecond)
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
        ? `${isSend ? '⬆ Đang gửi' : '⬇ Đang nhận'} · ${doneCount} / ${totalCount} file`
        : `${isSend ? '⬆' : '⬇'} ${formatUserStageLabel(statusStage, isSend)}`;

  const currentItem = snapshot?.entries[snapshot.currentIndex];
  const receiverRetry = !isSend && snapshot?.stage === 'stopped' && currentItem?.progress?.stage === 'verified';
  const senderResumeQueue = isSend && snapshot?.stage === 'stopped' && currentItem?.progress?.stage !== 'verified';
  const canPauseOrResume = !isDone && !isCancelled && !isStopped && !waitingForSenderResume
    && ['transferring', 'paused'].includes(effectiveStage);
  const canCancel = !isDone && !isCancelled && !isStopped && effectiveStage !== 'exporting';
  const hasProgress = completedBytes > 0 || (progress?.durableOffset ?? 0) > 0;

  const displayedEntries = snapshot && isBatch ? visibleSlice(snapshot.entries, snapshot.currentIndex, expanded) : [];
  const finalCode = cancelError || errorCode || snapshot?.reason;

  const runCancel = async (keepPartial: boolean) => {
    if (cancelling) return;
    setCancelError('');
    setCancelling(true);
    try {
      await onCancel(keepPartial);
      setCancelConfirm(false);
    } catch (failure) {
      setCancelError(failure instanceof Error && failure.message ? failure.message : 'BATCH_FAILED');
    } finally {
      setCancelling(false);
    }
  };

  const handleCancelClick = () => {
    if (cancelling) return;
    if (!hasProgress || waitingForSenderResume) {
      void runCancel(false);
      return;
    }
    setCancelConfirm(true);
  };

  return (
    <section className="card active-transfer-card" data-testid="active-transfer-card" data-stage={snapshot?.stage ?? effectiveStage}>
      {autoResumedNotice && (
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
            className={`transfer-headline stage-${isDone ? 'done' : paused || isStopped ? 'warn' : 'active'}`}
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
              {`${formatBytes(completedBytes)} / ${formatBytes(totalBytes)}${snapshot?.folderName && !isSend ? ` · Lưu tại ${formatFolderName(snapshot.folderName)}` : ''}`}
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
        className={`unified-progress-bar ${isDone ? 'bar-done' : paused || isStopped ? 'bar-paused' : ''}`}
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
                        onClick={() => onPreview(entry)}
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
            onClick={() => onPreview(singleEntry)}
          >
            👁 Xem trước
          </button>
        </div>
      )}

      {/* Inline smart cancel confirmation */}
      {cancelConfirm ? (
        <div className="cancel-confirm-box" role="group" aria-label="Xác nhận hủy">
          <p className="cancel-confirm-title">Dừng truyền giữa chừng?</p>
          <p className="cancel-confirm-desc">
            {`Đã truyền được ${percent}%. Bạn có muốn giữ phần đã nhận để tải tiếp lần sau không?`}
          </p>
          <div className="actions">
            <button type="button" disabled={cancelling} onClick={() => { void runCancel(true); }}>
              Dừng &amp; giữ phần tải dở
            </button>
            <button type="button" className="secondary danger-btn" disabled={cancelling} onClick={() => { void runCancel(false); }}>
              Hủy và xóa hẳn
            </button>
            <button type="button" className="secondary" disabled={cancelling} onClick={() => setCancelConfirm(false)}>
              Quay lại
            </button>
          </div>
        </div>
      ) : (
        <div className="actions transfer-card-actions">
          {canPauseOrResume && (
            <button
              type="button"
              className="secondary"
              disabled={paused && !dataOpen}
              onClick={paused ? onContinue : onPause}
            >
              {paused ? '▶ Tiếp tục' : '⏸ Tạm dừng'}
            </button>
          )}
          {canCancel && (
            <button type="button" className="secondary danger-btn" disabled={cancelling} onClick={handleCancelClick}>
              {waitingForSenderResume ? 'Hủy tải tiếp' : 'Hủy'}
            </button>
          )}
          {receiverRetry && onRetrySave && (
            <button type="button" onClick={onRetrySave}>
              Chọn lại thư mục &amp; lưu
            </button>
          )}
          {senderResumeQueue && onResumeQueue && (
            <button type="button" disabled={!canOffer} onClick={onResumeQueue}>
              Tiếp tục lượt gửi
            </button>
          )}
          {isDone && !isSend && canChooseDirectory && snapshot?.folderName && onOpenFolder && (
            <button type="button" className="secondary" onClick={onOpenFolder}>
              📂 Mở thư mục lưu
            </button>
          )}
          {(isDone || isCancelled) && onStartNew && (
            <button type="button" onClick={onStartNew}>
              Gửi hoặc nhận lượt mới
            </button>
          )}
        </div>
      )}

      {finalCode && (
        <p className="error" role="alert" data-error-code={finalCode}>
          {formatFriendlyError(finalCode)}
        </p>
      )}
    </section>
  );
}
