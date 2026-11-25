import type { TransferRecord } from '../storage/storage-types';
import type { ResumeAvailableEntry } from './protocol-types';
import { formatBytes } from './progress';
import { formatFriendlyError } from './resume-errors';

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
  const showRemoteHint = paired && records.length === 0 && remoteFiles.length > 0;
  if (records.length === 0 && !showRemoteHint && !error) return null;

  return (
    <div className="resume-banner-stack" data-testid="resume-banner-region">
      {records.map(record => {
        const pct = record.manifest.size > 0
          ? Math.min(99, Math.round((record.checkpoint.durableOffset / record.manifest.size) * 100))
          : 0;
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
                  disabled={!canResume || busy}
                  onClick={() => void onResume(record)}
                >
                  Tiếp tục tải
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void onDiscard(record.manifest.transferId)}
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
            <span className="resume-banner-badge">{`ℹ️ Máy kia đang có ${remoteFiles.length} file tải dở`}</span>
            {remoteFiles.slice(0, 2).map(file => {
              const pct = file.size > 0 ? Math.min(99, Math.round((file.durableOffset / file.size) * 100)) : 0;
              return (
                <p key={file.transferId} className="resume-banner-meta">
                  <strong className="filename">{file.name}</strong>{` · Đã nhận ${pct}% — Chờ máy kia bấm Tiếp tục`}
                </p>
              );
            })}
            {remoteFiles.length > 2 && (
              <p className="resume-banner-meta">{`+ ${remoteFiles.length - 2} file khác`}</p>
            )}
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="error resume-banner-error" data-error-code={error}>
          <span>{formatFriendlyError(error)}</span>
          {onDismissError && (
            <button type="button" className="secondary" onClick={onDismissError}>
              Đã hiểu
            </button>
          )}
        </div>
      )}
    </div>
  );
}
