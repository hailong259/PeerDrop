import { useRef, useState, type DragEvent, type ChangeEvent } from 'react';
import { formatBytes } from '../transfer/progress';

interface Props {
  canOffer: boolean;
  canSelect?: boolean;
  onFilesSelected: (files: FileList | null) => void;
  pendingFiles?: File[];
  onRemovePendingFile?: (index: number) => void;
  onClearPendingFiles?: () => void;
  onSendBatch?: () => void | Promise<void>;
  disabled?: boolean;
}

export function DropZone({
  canOffer,
  canSelect = canOffer,
  onFilesSelected,
  pendingFiles = [],
  onRemovePendingFile,
  onClearPendingFiles,
  onSendBatch,
  disabled
}: Props) {
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleDragOver = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    if (!disabled && canSelect) setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (!disabled && canSelect && e.dataTransfer.files) {
      onFilesSelected(e.dataTransfer.files);
    }
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    if (input.files && input.files.length > 0) {
      onFilesSelected(input.files);
      queueMicrotask(() => { input.value = ''; });
    }
  };

  const handleSendClick = () => {
    if (!onSendBatch) return;
    void Promise.resolve(onSendBatch()).catch(() => {});
  };

  const hasFiles = pendingFiles.length > 0;
  const isSendDisabled = !canOffer || !hasFiles || disabled;

  return (
    <div className="dropzone-container">
      <label
        className={`dropzone ${hasFiles ? 'dropzone-compact' : ''} ${isDragging ? 'dropzone-active' : ''} ${!canSelect || disabled ? 'dropzone-disabled' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {hasFiles ? (
          <span className="dropzone-compact-cta">+ Thêm hoặc kéo thả thêm file</span>
        ) : (
          <>
            <div className="dropzone-icon" aria-hidden="true">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="17 8 12 3 7 8"/>
                <line x1="12" y1="3" x2="12" y2="15"/>
              </svg>
            </div>
            <p className="dropzone-prompt">
              <strong>Kéo thả file vào đây</strong> hoặc bấm để chọn file
            </p>
            <span className="dropzone-subtext">Gửi ảnh, video, tài liệu không giới hạn dung lượng</span>
          </>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          aria-label="Chọn file gửi"
          disabled={!canSelect || disabled}
          onClick={e => { e.currentTarget.value = ''; }}
          onChange={handleChange}
        />
      </label>

      {hasFiles && (
        <div className="dropzone-pending-card">
          <div className="dropzone-pending-header">
            <h3>{`Đã chọn ${pendingFiles.length} file`}</h3>
            <span className="dropzone-total-size">
              {formatBytes(pendingFiles.reduce((acc, f) => acc + f.size, 0))}
            </span>
          </div>
          <ul className="batch-entries">
            {pendingFiles.map((file, index) => (
              <li key={`${file.name}-${file.size}-${index}`}>
                <span className="filename">{file.name}</span>
                <small>{formatBytes(file.size)}</small>
                {onRemovePendingFile && (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Xóa ${file.name}`}
                    disabled={disabled}
                    onClick={() => onRemovePendingFile(index)}
                  >
                    ✕
                  </button>
                )}
              </li>
            ))}
          </ul>
          <div className="dropzone-actions">
            {onClearPendingFiles && (
              <button
                type="button"
                className="secondary"
                disabled={disabled}
                onClick={onClearPendingFiles}
              >
                Xóa danh sách
              </button>
            )}
            <button
              type="button"
              data-testid="send-batch"
              disabled={isSendDisabled}
              onClick={handleSendClick}
            >
              {`Gửi ${pendingFiles.length} file ngay`}
            </button>
          </div>
        </div>
      )}

      {!hasFiles && (
        <div className="dropzone-actions">
          <button type="button" data-testid="send-batch" disabled={true}>
            Gửi file
          </button>
        </div>
      )}
    </div>
  );
}
