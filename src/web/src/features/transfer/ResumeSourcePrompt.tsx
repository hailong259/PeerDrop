import { useState, type DragEvent } from 'react';
import { useI18n } from '../../i18n/I18nContext';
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
  const { locale, t, format } = useI18n();
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');
  const [prevError, setPrevError] = useState(error);

  if (prevError !== error) {
    setPrevError(error);
    if (error) setLocalError('');
  }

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
      setLocalError(
        failure instanceof Error && failure.message ? failure.message : 'RESUME_FAILED'
      );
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
    <section
      className="card resume-source-card"
      data-testid="resume-source-request"
      aria-label={t.resumePrompt.regionAria}
    >
      <div className="resume-source-header">
        <span className="resume-source-eyebrow">{t.resumePrompt.eyebrow}</span>
        <h2 className="filename">{`${record.manifest.name} (${formatBytes(record.manifest.size, locale)})`}</h2>
        <p className="resume-source-desc">
          {t.resumePrompt.descBeforePct}
          <strong>{`${pct}%`}</strong>
          {t.resumePrompt.descMiddle}
          <strong>{format(t.resumePrompt.descRemaining, { percent: remainingPct })}</strong>.
        </p>
      </div>

      {activeError && (
        <p role="alert" className="error" data-error-code={activeError}>
          {formatFriendlyError(
            activeError,
            {
              wrongFileName,
              expectedName: record.manifest.name,
              expectedSize: record.manifest.size
            },
            locale
          )}
        </p>
      )}

      {/* Keyboard users activate the nested file input; drag-and-drop is pointer-only. */}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <label
        className={`resume-drop-picker ${dragging ? 'dropzone-active' : ''} ${isDisabled ? 'dropzone-disabled' : ''}`}
        onDragOver={e => {
          e.preventDefault();
          if (!isDisabled) setDragging(true);
        }}
        onDragLeave={e => {
          e.preventDefault();
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragging(false);
          }
        }}
        onDrop={handleDrop}
      >
        <span className="resume-drop-title">
          {submitting
            ? t.resumePrompt.checking
            : format(t.resumePrompt.pickButton, { name: record.manifest.name })}
        </span>
        <span className="resume-drop-sub">{t.resumePrompt.dropHint}</span>
        <input
          type="file"
          aria-label={t.resumePrompt.inputAria}
          disabled={isDisabled}
          onClick={e => {
            e.currentTarget.value = '';
          }}
          onChange={e => {
            const input = e.currentTarget;
            const picked = input.files?.[0];
            void handlePicked(picked);
            queueMicrotask(() => {
              input.value = '';
            });
          }}
        />
      </label>

      <div className="actions resume-source-actions">
        <button type="button" className="secondary" disabled={submitting} onClick={onReject}>
          {t.resumePrompt.cancelResume}
        </button>
      </div>
    </section>
  );
}
