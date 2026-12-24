import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { formatBytes } from '../transfer/progress';
import type { TransferProgress } from '../transfer/protocol-types';
import type { TransferController } from '../transfer/transfer-controller';
import {
  readConnectionDiagnostics,
  redactDiagnostics,
  type ConnectionDiagnostics
} from './diagnostics';
import { readTransferTiming, type TransferTiming } from './transfer-timing';

interface Props {
  pc: RTCPeerConnection | null;
  transfer: TransferController | null;
  progress: TransferProgress | null;
  allowTurn?: boolean;
  summaryLabel?: string;
  className?: string;
}

export function DiagnosticsPanel({
  pc,
  transfer,
  progress,
  allowTurn = false,
  summaryLabel,
  className
}: Props) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const timingTitleId = useId();
  const [statsState, setStatsState] = useState<{
    pc: RTCPeerConnection | null;
    transfer: TransferController | null;
    value: ConnectionDiagnostics | null;
    timing: TransferTiming | null;
  } | null>(null);
  const stageKey = `${progress?.transferId ?? ''}:${progress?.stage ?? ''}`;
  const [stageDuration, setStageDuration] = useState<{ key: string; seconds: number }>({
    key: stageKey,
    seconds: 0
  });
  const connectionStartRef = useRef(0);
  const stageStartRef = useRef(0);

  useEffect(() => {
    connectionStartRef.current = performance.now();
  }, [pc]);

  useEffect(() => {
    stageStartRef.current = performance.now();
  }, [stageKey]);

  useEffect(() => {
    if (!open) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const value = pc ? await readConnectionDiagnostics(pc, allowTurn) : null;
      if (stopped) return;
      // Timing is display only. It is read on the same poll and never passed to the export.
      const timing = readTransferTiming(transfer?.metrics, performance.now());
      setStatsState({ pc, transfer, value, timing });
      setStageDuration({
        key: stageKey,
        seconds: Math.max(0, Math.floor((performance.now() - stageStartRef.current) / 1000))
      });
      timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pc, transfer, open, stageKey, allowTurn]);

  const stats = open && statsState?.pc === pc ? statsState.value : null;
  const timing = open && statsState?.transfer === transfer ? statsState.timing : null;
  const numberFormat = new Intl.NumberFormat(locale === 'vi' ? 'vi-VN' : 'en-US', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  });
  const seconds = (ms: number) => `${numberFormat.format(ms / 1000)}${t.diagnostics.secondsSuffix}`;
  const stageDurationSec = open && stageDuration.key === stageKey ? stageDuration.seconds : 0;

  async function download(): Promise<void> {
    const value = redactDiagnostics({
      ...(pc ? await readConnectionDiagnostics(pc, allowTurn) : {}),
      stage: progress?.stage ?? 'idle',
      bytesQueued: progress?.bytesQueued ?? 0,
      bytesReceived: progress?.bytesReceived ?? 0,
      durableOffset: progress?.durableOffset ?? 0,
      totalBytes: progress?.totalBytes ?? 0,
      engineBufferBytes: transfer?.metrics.engineBufferBytes ?? 0,
      outstandingBytes: transfer?.metrics.outstandingBytes ?? 0,
      storageWriteMs: null,
      stageDurationMs: Math.max(0, performance.now() - stageStartRef.current),
      connectionDurationMs: pc ? Math.max(0, performance.now() - connectionStartRef.current) : null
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
              {stageDurationSec}
              {t.diagnostics.secondsSuffix}
            </dd>
          </dl>
          {timing && (
            <section aria-labelledby={timingTitleId} data-testid="transfer-timing">
              <h3 id={timingTitleId} className="diagnostics-subheading">
                {t.diagnostics.timing.title}
              </h3>
              <p className="diagnostics-note">{t.diagnostics.timing.note}</p>
              <dl>
                <dt>{t.diagnostics.timing.throughput}</dt>
                <dd>
                  {timing.bytesPerSecond === null
                    ? noData
                    : `${formatBytes(timing.bytesPerSecond, locale)}${t.diagnostics.timing.perSecondSuffix}`}
                </dd>
                <dt>{t.diagnostics.timing.elapsed}</dt>
                <dd>
                  {seconds(timing.elapsedMs)} ({formatBytes(timing.transferredBytes, locale)})
                </dd>
                {timing.stages.map(stage => (
                  <Fragment key={stage.key}>
                    <dt>{t.diagnostics.timing[stage.key]}</dt>
                    <dd>{seconds(stage.ms)}</dd>
                  </Fragment>
                ))}
                {timing.journalTransactions > 0 && (
                  <>
                    <dt>{t.diagnostics.timing.journalTransactions}</dt>
                    <dd>{timing.journalTransactions}</dd>
                  </>
                )}
              </dl>
            </section>
          )}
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
