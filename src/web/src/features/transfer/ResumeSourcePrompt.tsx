import { useEffect, useState, type DragEvent } from 'react';
import type { TransferRecord } from '../storage/storage-types';
import { formatBytes } from './progress';
import { clampedResumePercent, formatFriendlyError } from './resume-errors';

interface Props {
  record: TransferRecord;
  disabled: boolean;
  error: string;
  wrongFileName?: string;
  onSelectAndResume: (file: File) => Promise<void>;
  onReject: () => void;
}

export function ResumeSourcePrompt({
  record,
  disabled,
  error,
  wrongFileName,
  onSelectAndResume,
  onReject
}: Props) {
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (error) setLocalError('');
  }, [error]);

  const pct = clampedResumePercent(record.checkpoint.durableOffset, record.manifest.size);
  const remainingPct = Math.max(1, 100 - pct);
  const isDisabled = disabled || submitting;
  const activeError = error || localError;

  const handlePicked = async (file: File | undefined | null) => {
    if (!file || isDisabled) return;
    setLocalError('');
    setSubmitting(true);
    try {
      await onSelectAndResume(file);
    } catch (failure) {
      setLocalError(failure instanceof Error && failure.message ? failure.message : 'RESUME_FAILED');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragging(false);
    void handlePicked(e.dataTransfer.files?.[0]);
  };

  return (
    <section className="card resume-source-card" data-testid="resume-source-request" aria-label="Yêu cầu chọn lại file nguồn">
      <div className="resume-source-header">
        <span className="resume-source-eyebrow">🔁 Chọn lại file để gửi tiếp</span>
        <h2 className="filename">{`${record.manifest.name} (${formatBytes(record.manifest.size)})`}</h2>
        <p className="resume-source-desc">
          Máy kia đã nhận được <strong>{`${pct}%`}</strong> từ lần trước. Bạn chỉ cần chọn lại đúng file này — hệ thống sẽ tự kiểm tra và gửi tiếp <strong>{`${remainingPct}% còn lại`}</strong> ngay.
        </p>
      </div>

      {activeError && (
        <p role="alert" className="error" data-error-code={activeError}>
          {formatFriendlyError(activeError, {
            wrongFileName,
            expectedName: record.manifest.name,
            expectedSize: record.manifest.size
          })}
        </p>
      )}

      <label
        className={`resume-drop-picker ${dragging ? 'dropzone-active' : ''} ${isDisabled ? 'dropzone-disabled' : ''}`}
        onDragOver={e => { e.preventDefault(); if (!isDisabled) setDragging(true); }}
        onDragLeave={e => {
          e.preventDefault();
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragging(false);
          }
        }}
        onDrop={handleDrop}
      >
        <span className="resume-drop-title">
          {submitting ? 'Đang kiểm tra file để tiếp tục...' : `📂 Bấm để chọn lại “${record.manifest.name}”`}
        </span>
        <span className="resume-drop-sub">Hoặc kéo thả file vào đây · Tự động gửi tiếp ngay sau khi chọn</span>
        <input
          type="file"
          aria-label="Chọn lại file để gửi tiếp"
          disabled={isDisabled}
          onClick={e => { e.currentTarget.value = ''; }}
          onChange={e => {
            const input = e.currentTarget;
            const picked = input.files?.[0];
            void handlePicked(picked);
            queueMicrotask(() => { input.value = ''; });
          }}
        />
      </label>

      <div className="actions resume-source-actions">
        <button type="button" className="secondary" disabled={submitting} onClick={onReject}>
          Không tiếp tục
        </button>
      </div>
    </section>
  );
}
