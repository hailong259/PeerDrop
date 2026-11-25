import { useState } from 'react';
import type { TransferRecord } from '../storage/storage-types';
import type { ResumeAvailableEntry } from './protocol-types';
import { formatBytes } from './progress';
import { clampedResumePercent, formatFriendlyError } from './resume-errors';

interface Props {
  records: TransferRecord[];
  remoteFiles?: ResumeAvailableEntry[];
  paired: boolean;
  canResume: boolean;
  busy: boolean;
  error?: string;
  onResume: (record: TransferRecord) => Promise<void>;
  onDiscard: (transferId: string) => Promise<void>;
  onDismissError?: () => void;
}

export function ResumeBanner({
  records,
  remoteFiles = [],
  paired,
  canResume,
  busy,
  error,
  onResume,
  onDiscard,
  onDismissError
}: Props) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [localError, setLocalError] = useState('');

  const remoteOnly = remoteFiles.filter(
    rf => !records.some(r => r.manifest.transferId === rf.transferId)
  );
  const showRemoteHint = paired && remoteOnly.length > 0;
  const activeError = error || localError;
  if (records.length === 0 && !showRemoteHint && !activeError) return null;

  const isBusy = busy || pendingId !== null;
  const runAction = async (transferId: string, action: () => Promise<void>) => {
    if (isBusy) return;
    setLocalError('');
    setPendingId(transferId);
    try {
      await action();
    } catch (failure) {
      setLocalError(failure instanceof Error && failure.message ? failure.message : 'RESUME_FAILED');
    } finally {
      setPendingId(null);
    }
  };

  return (
    <div className="resume-banner-stack" data-testid="resume-banner-region">
      {records.map(record => {
        const pct = clampedResumePercent(record.checkpoint.durableOffset, record.manifest.size);
        return (
          <div
            key={record.manifest.transferId}
            className="resume-banner"
            data-testid="resume-record"
            data-transfer-id={record.manifest.transferId}
            data-durable={record.checkpoint.durableOffset}
          >
            <div className="resume-banner-info">
              <span className="resume-banner-badge">⏳ File tải dở từ lần trước</span>
              <strong className="filename">{record.manifest.name}</strong>
              <p className="resume-banner-meta">
                {`Đã nhận ${pct}% (${formatBytes(record.checkpoint.durableOffset)} / ${formatBytes(record.manifest.size)})`}
              </p>
              {!paired && (
                <p className="resume-banner-hint">
                  👉 Hãy ghép đôi lại với máy gửi để tải tiếp phần còn lại.
                </p>
              )}
            </div>
            <div className="resume-banner-actions">
              {paired && (
                <button
                  type="button"
                  disabled={!canResume || isBusy}
                  onClick={() => void runAction(record.manifest.transferId, () => onResume(record))}
                >
                  Tiếp tục tải
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={isBusy}
                onClick={() => void runAction(record.manifest.transferId, () => onDiscard(record.manifest.transferId))}
              >
                Xóa
              </button>
            </div>
          </div>
        );
      })}

      {showRemoteHint && (
        <div className="resume-banner resume-banner-info-only" data-testid="remote-resume-hint">
          <div className="resume-banner-info">
            <span className="resume-banner-badge">{`ℹ️ Máy kia đang có ${remoteOnly.length} file tải dở`}</span>
            {remoteOnly.slice(0, 2).map(file => {
              const pct = clampedResumePercent(file.durableOffset, file.size);
              return (
                <p key={file.transferId} className="resume-banner-meta">
                  <strong className="filename">{file.name}</strong>{` · Đã nhận ${pct}% — Chờ máy kia bấm Tiếp tục`}
                </p>
              );
            })}
            {remoteOnly.length > 2 && (
              <p className="resume-banner-meta">{`+ ${remoteOnly.length - 2} file khác`}</p>
            )}
          </div>
        </div>
      )}

      {activeError && (
        <div role="alert" className="error resume-banner-error" data-error-code={activeError}>
          <span>{formatFriendlyError(activeError)}</span>
          {(onDismissError || (!error && localError)) && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setLocalError('');
                onDismissError?.();
              }}
            >
              Đã hiểu
            </button>
          )}
        </div>
      )}
    </div>
  );
}
