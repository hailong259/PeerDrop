import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { formatBytes } from '../transfer/progress';
import type { TransferProgress } from '../transfer/protocol-types';
import type { TransferController } from '../transfer/transfer-controller';
import {
  readConnectionDiagnostics,
  redactDiagnostics,
  type ConnectionDiagnostics
} from './diagnostics';

interface Props {
  pc: RTCPeerConnection | null;
  transfer: TransferController | null;
  progress: TransferProgress | null;
  summaryLabel?: string;
  className?: string;
}

export function DiagnosticsPanel({ pc, transfer, progress, summaryLabel, className }: Props) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<ConnectionDiagnostics | null>(null);
  const [now, setNow] = useState(performance.now());
  const connectionStart = useMemo(() => performance.now(), [pc]);
  const stageStart = useMemo(() => performance.now(), [progress?.transferId, progress?.stage]);

  useEffect(() => {
    setStats(null);
    if (!open) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const value = pc ? await readConnectionDiagnostics(pc) : null;
      if (stopped) return;
      setStats(value);
      setNow(performance.now());
      timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pc, open]);

  async function download(): Promise<void> {
    const value = redactDiagnostics({
      ...(pc ? await readConnectionDiagnostics(pc) : {}),
      stage: progress?.stage ?? 'idle',
      bytesQueued: progress?.bytesQueued ?? 0,
      bytesReceived: progress?.bytesReceived ?? 0,
      durableOffset: progress?.durableOffset ?? 0,
      totalBytes: progress?.totalBytes ?? 0,
      engineBufferBytes: transfer?.metrics.engineBufferBytes ?? 0,
      outstandingBytes: transfer?.metrics.outstandingBytes ?? 0,
      storageWriteMs: null,
      stageDurationMs: Math.max(0, performance.now() - stageStart),
      connectionDurationMs: pc ? Math.max(0, performance.now() - connectionStart) : null
    });
    const link = document.createElement('a');
    link.href =
      'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(value, null, 2));
    link.download = 'peerdrop-diagnostics.json';
    document.body.append(link);
    link.click();
    link.remove();
  }

  const noData = t.diagnostics.noData;

  return (
    <details
      className={className ? `connection-diagnostics ${className}` : 'connection-diagnostics'}
      onToggle={event => setOpen(event.currentTarget.open)}
    >
      <summary>{summaryLabel ?? t.diagnostics.defaultSummary}</summary>
      {open && (
        <div>
          <p>{t.diagnostics.privacyNote}</p>
          <dl data-testid="connection-diagnostics">
            <dt>{t.diagnostics.connectionState}</dt>
            <dd>{stats?.connectionState ?? noData}</dd>
            <dt>{t.diagnostics.iceState}</dt>
            <dd>{stats?.iceState ?? noData}</dd>
            <dt>{t.diagnostics.candidateTypes}</dt>
            <dd data-testid="candidate-types">
              {stats?.localCandidateType ?? noData} / {stats?.remoteCandidateType ?? noData}
            </dd>
            <dt>{t.diagnostics.protocolRtt}</dt>
            <dd>
              {stats?.protocol ?? noData} /{' '}
              {stats?.rttSeconds == null ? noData : `${Math.round(stats.rttSeconds * 1000)} ms`}
            </dd>
            <dt>{t.diagnostics.engineBuffer}</dt>
            <dd>
              {formatBytes(transfer?.metrics.engineBufferBytes ?? 0, locale)} /{' '}
              {formatBytes(transfer?.metrics.outstandingBytes ?? 0, locale)}
            </dd>
            <dt>{t.diagnostics.stageDuration}</dt>
            <dd>
              {Math.max(0, Math.floor((now - stageStart) / 1000))}
              {t.diagnostics.secondsSuffix}
            </dd>
          </dl>
          {stats?.scopeViolation && (
            <p role="alert" className="error">
              {t.diagnostics.scopeViolation}
            </p>
          )}
          <button type="button" className="secondary" onClick={() => void download()}>
            {t.diagnostics.downloadButton}
          </button>
        </div>
      )}
    </details>
  );
}
