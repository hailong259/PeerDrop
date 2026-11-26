import { useState } from 'react';
import { pluralFileUnit } from '../../i18n';
import { useI18n } from '../../i18n/I18nContext';
import type { TransferRecord } from '../storage/storage-types';
import { formatBytes } from './progress';
import type { ResumeAvailableEntry } from './protocol-types';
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
  const { locale, t, format } = useI18n();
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
      setLocalError(
        failure instanceof Error && failure.message ? failure.message : 'RESUME_FAILED'
      );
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
              <span className="resume-banner-badge">{t.resumeBanner.badge}</span>
              <strong className="filename">{record.manifest.name}</strong>
              <p className="resume-banner-meta">
                {format(t.resumeBanner.receivedProgress, {
                  percent: pct,
                  received: formatBytes(record.checkpoint.durableOffset, locale),
                  total: formatBytes(record.manifest.size, locale)
                })}
              </p>
              {!paired && <p className="resume-banner-hint">{t.resumeBanner.unpairedHint}</p>}
            </div>
            <div className="resume-banner-actions">
              {paired && (
                <button
                  type="button"
                  disabled={!canResume || isBusy}
                  onClick={() => void runAction(record.manifest.transferId, () => onResume(record))}
                >
                  {t.resumeBanner.continueBtn}
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={isBusy}
                onClick={() =>
                  void runAction(record.manifest.transferId, () =>
                    onDiscard(record.manifest.transferId)
                  )
                }
              >
                {t.resumeBanner.deleteBtn}
              </button>
            </div>
          </div>
        );
      })}

      {showRemoteHint && (
        <div className="resume-banner resume-banner-info-only" data-testid="remote-resume-hint">
          <div className="resume-banner-info">
            <span className="resume-banner-badge">
              {format(t.resumeBanner.remoteBadge, {
                count: remoteOnly.length,
                unit: pluralFileUnit(locale, remoteOnly.length)
              })}
            </span>
            {remoteOnly.slice(0, 2).map(file => {
              const pct = clampedResumePercent(file.durableOffset, file.size);
              return (
                <p key={file.transferId} className="resume-banner-meta">
                  <strong className="filename">{file.name}</strong>
                  {format(t.resumeBanner.remoteItemMeta, { percent: pct })}
                </p>
              );
            })}
            {remoteOnly.length > 2 && (
              <p className="resume-banner-meta">
                {format(t.resumeBanner.remoteMore, {
                  count: remoteOnly.length - 2
                })}
              </p>
            )}
          </div>
        </div>
      )}

      {activeError && (
        <div role="alert" className="error resume-banner-error" data-error-code={activeError}>
          <span>{formatFriendlyError(activeError, undefined, locale)}</span>
          {(onDismissError || (!error && localError)) && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setLocalError('');
                onDismissError?.();
              }}
            >
              {t.common.understood}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
