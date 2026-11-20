import {type ReactNode} from 'react';
import type {BatchSnapshot, BatchStage} from '../transfer/batch-types';
import type {TransferProgress} from '../transfer/protocol-types';
import {formatBytes} from '../transfer/progress';
import {formatFolderName} from '../transfer/batch-ui-helpers';

interface Props {
  snapshot: BatchSnapshot | null;
  progress?: TransferProgress | null;
  direction?: 'send' | 'receive';
  fileActive?: boolean;
  readiness?: { canOffer: boolean; canChooseDirectory: boolean };
  onAcceptBatch?: () => void;
  onRejectBatch?: () => void;
  onRetrySave?: () => void;
  onResumeQueue?: () => void;
  onCancelBatch?: (keep: boolean) => void;
  children?: ReactNode;
}

const stages: Record<BatchStage, string> = {
  authorizing: 'Đang chuẩn bị lượt gửi',
  'awaiting-consent': 'Đang chờ chọn thư mục',
  'choosing-directory': 'Đang chọn thư mục',
  transferring: 'Đang truyền file',
  stopped: 'Lượt gửi đang dừng',
  done: 'Đã lưu toàn bộ file',
  cancelled: 'Đã hủy lượt gửi',
  rejected: 'Lượt gửi kết thúc'
};

const items: Record<string, string> = {
  queued: 'Đang chờ',
  transferring: 'Đang truyền',
  verified: 'Đã xác minh',
  saving: 'Đang lưu',
  saved: 'Đã lưu',
  failed: 'Gặp lỗi'
};

const errors: Record<string, string> = {
  DIRECTORY_PICKER_UNSUPPORTED: 'Trình duyệt không hỗ trợ chọn thư mục có quyền ghi ở địa chỉ này.'
};

export function TransferFeed({
  snapshot,
  direction,
  fileActive = false,
  readiness = { canOffer: false, canChooseDirectory: false },
  onAcceptBatch,
  onRejectBatch,
  onRetrySave,
  onResumeQueue,
  onCancelBatch,
  children
}: Props) {
  if (!snapshot && !children) return null;

  const incoming = snapshot?.direction === 'receive' || (!snapshot && direction === 'receive');
  const current = snapshot?.entries[snapshot.currentIndex];
  const choosing = snapshot?.stage === 'awaiting-consent' || snapshot?.stage === 'choosing-directory';
  const receiverRetry = incoming && snapshot?.stage === 'stopped' && current?.progress?.stage === 'verified';
  const senderContinue = !incoming && snapshot?.stage === 'stopped' && current?.progress?.stage !== 'verified' && !current?.progress?.durableOffset;
  const busy = !!snapshot && !['done', 'cancelled', 'rejected'].includes(snapshot.stage);

  return (
    <section className="card batch transfer-feed" aria-label="Lượt gửi file">
      <div className="batch-title">
        <h2>{incoming ? 'Nhận file' : 'Gửi file'}</h2>
        {snapshot && (
          <span
            className="batch-state"
            role="status"
            data-testid="batch-stage"
            data-stage={snapshot.stage}
          >
            {stages[snapshot.stage]}
          </span>
        )}
      </div>

      {snapshot && (
        <>
          <p className="batch-summary" data-testid="batch-progress">
            {snapshot.entries.filter(entry => entry.stage === 'saved').length}/{snapshot.entries.length} file đã lưu
            {' · '}
            {formatBytes(snapshot.entries.reduce((total, entry) => total + entry.size, 0))}
          </p>

          {snapshot.folderName && (
            <p className="folder-note">Thư mục lưu · {formatFolderName(snapshot.folderName)}</p>
          )}

          <ol className="batch-entries">
            {snapshot.entries.map((entry, index) => (
              <li
                key={entry.transferId}
                aria-current={fileActive && index === snapshot.currentIndex ? 'true' : undefined}
              >
                <div className="batch-entry-left">
                  <span
                    className="filename"
                    data-testid={incoming ? 'incoming-name' : undefined}
                  >
                    {entry.name}
                  </span>
                  <small>{formatBytes(entry.size)}</small>
                </div>
                <div className="batch-entry-right">
                  <span className={`batch-item-state item-stage-${entry.stage}`}>
                    {items[entry.stage] ?? entry.stage}
                  </span>
                  {entry.stage === 'saved' && (
                    <span className="auto-cleaned-badge" title="Đã tự động dọn dẹp bộ nhớ tạm">
                      ✓ Đã dọn dẹp
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ol>

          {incoming && choosing && (
            <div className="actions">
              <button
                type="button"
                disabled={!readiness.canChooseDirectory || snapshot.stage === 'choosing-directory'}
                onClick={onAcceptBatch}
              >
                Chấp nhận và chọn thư mục
              </button>
              <button
                type="button"
                className="secondary"
                onClick={onRejectBatch}
              >
                Từ chối
              </button>
            </div>
          )}

          {incoming && choosing && !readiness.canChooseDirectory && (
            <p className="notice">{errors.DIRECTORY_PICKER_UNSUPPORTED}</p>
          )}

          {receiverRetry && (
            <button type="button" onClick={onRetrySave}>
              Chọn thư mục và thử lưu lại
            </button>
          )}

          {senderContinue && (
            <button
              type="button"
              disabled={!readiness.canOffer}
              onClick={onResumeQueue}
            >
              Tiếp tục lượt gửi
            </button>
          )}

          {busy && !choosing && !fileActive && (
            <button
              className="secondary"
              type="button"
              onClick={() => onCancelBatch?.(true)}
            >
              Dừng lượt gửi
            </button>
          )}
        </>
      )}

      {children}
    </section>
  );
}
