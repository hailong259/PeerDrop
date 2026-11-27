import { useRef, useState, type KeyboardEvent } from 'react';
import { pluralFileUnit } from '../../i18n';
import { useI18n } from '../../i18n/I18nContext';
import type { TransferRecord } from '../storage/storage-types';
import { ActiveTransferCard } from './ActiveTransferCard';
import type { BatchItem, BatchSnapshot } from './batch-types';
import { DropZone } from './DropZone';
import { formatBytes } from './progress';
import type { ResumeAvailableEntry, TransferProgress } from './protocol-types';
import { formatFriendlyError } from './resume-errors';
import { ResumeBanner } from './ResumeBanner';
import { ResumeSourcePrompt } from './ResumeSourcePrompt';
import { TextShareCard } from './TextShareCard';
import { isTransferActive } from './transfer-state';

export type WorkspacePhase = 'unpaired' | 'resuming-sender' | 'incoming-offer' | 'active' | 'idle';

export interface TransferWorkspaceProps {
  paired: boolean;
  peerName?: string;
  canOffer: boolean;
  canAuthorizeResume?: boolean;
  canSelect: boolean;
  dataOpen: boolean;
  canChooseDirectory: boolean;
  pendingFiles: File[];
  onFilesSelected: (files: FileList | null) => void;
  onRemovePendingFile: (index: number) => void;
  onClearPendingFiles: () => void;
  onSendBatch: () => void | Promise<void>;
  onSendText: (text: string) => Promise<void>;
  lastReceivedText: string | null;
  snapshot: BatchSnapshot | null;
  progress: TransferProgress | null;
  fileName?: string;
  direction?: 'send' | 'receive';
  resumeRequest: TransferRecord | null;
  unfinishedRecords: TransferRecord[];
  remoteResumeFiles: ResumeAvailableEntry[];
  isPaused: boolean;
  autoResumedNotice?: string | null;
  onAcceptBatch: () => void | Promise<void>;
  onRejectBatch: () => void | Promise<void>;
  onPause: () => void;
  onContinue: () => void;
  onCancel: (keepPartial: boolean) => Promise<void>;
  onPreview?: (entry: BatchItem) => void | Promise<void>;
  onOpenFolder?: () => void | Promise<void>;
  onRetrySave?: () => void | Promise<void>;
  onResumeQueue?: () => void | Promise<void>;
  onStartNew?: () => void;
  onResumeRecord: (record: TransferRecord) => Promise<void>;
  onDiscardRecord: (transferId: string) => Promise<void>;
  onSelectAndResume: (file: File) => Promise<void>;
  onRejectResume: () => void | Promise<void>;
  resumeError: string;
  wrongFileName?: string;
  workspaceError: string;
  onDismissResumeError?: () => void;
  onDismissWorkspaceError?: () => void;
}

/** Derives the mutually exclusive UI phase for TransferWorkspace from connection and transfer state. */
export function resolveWorkspaceState({
  paired,
  snapshot,
  progress,
  resumeRequest
}: {
  paired: boolean;
  snapshot: BatchSnapshot | null;
  progress: TransferProgress | null;
  resumeRequest: TransferRecord | null;
}): WorkspacePhase {
  if (!paired) return 'unpaired';

  const isResumingSender =
    !!resumeRequest &&
    progress?.transferId === resumeRequest.manifest.transferId &&
    (progress.stage === 'awaiting-consent' || progress.stage === 'preparing');
  if (isResumingSender) return 'resuming-sender';

  const isIncomingOffer =
    !!snapshot &&
    snapshot.direction === 'receive' &&
    ['awaiting-consent', 'choosing-directory'].includes(snapshot.stage);
  if (isIncomingOffer) return 'incoming-offer';

  const isUnstartedReceiverDismissal =
    !!snapshot &&
    snapshot.direction === 'receive' &&
    (snapshot.stage === 'rejected' || snapshot.stage === 'cancelled') &&
    snapshot.entries.every(e => e.stage === 'queued') &&
    (!progress || progress.stage === 'idle');

  const isActiveOrFinished =
    (!!snapshot && !isUnstartedReceiverDismissal) ||
    isTransferActive(progress) ||
    (!!progress && progress.stage !== 'idle');
  if (isActiveOrFinished) return 'active';

  return 'idle';
}

/** Resolves the next active tab for WAI-ARIA horizontal tablist keyboard navigation. */
export function resolveNextTab(current: 'file' | 'text', key: string): 'file' | 'text' | null {
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowRight':
      return current === 'file' ? 'text' : 'file';
    case 'Home':
      return 'file';
    case 'End':
      return 'text';
    default:
      return null;
  }
}

/** Maps caught async failures to canonical friendly error codes. */
export function normalizeWorkspaceError(failure: unknown, fallbackCode = 'BATCH_FAILED'): string {
  if ((failure as { name?: string } | null)?.name === 'NotAllowedError') {
    return 'DIRECTORY_PERMISSION_DENIED';
  }
  if (failure instanceof Error && failure.message) {
    return failure.message;
  }
  return fallbackCode;
}

/** Executes an async workspace action behind a synchronous ref lock and surfaces failures safely. */
export async function executeLockedWorkspaceAction(
  lockRef: { current: boolean },
  action: () => void | Promise<void>,
  fallbackCode: string,
  onStart: () => void,
  onError: (code: string) => void,
  onFinish?: () => void
): Promise<void> {
  if (lockRef.current) return;
  lockRef.current = true;
  onStart();
  try {
    await action();
  } catch (failure) {
    onError(normalizeWorkspaceError(failure, fallbackCode));
  } finally {
    lockRef.current = false;
    onFinish?.();
  }
}

/** State-driven transfer workspace orchestrating idle tabs, incoming consent, active progress, and resume flows. */
export function TransferWorkspace(props: TransferWorkspaceProps) {
  const { locale, t, format } = useI18n();
  const [tab, setTab] = useState<'file' | 'text'>('file');
  const [busyAction, setBusyAction] = useState(false);
  const [localError, setLocalError] = useState('');
  const [localResumeError, setLocalResumeError] = useState('');
  const [dismissedReason, setDismissedReason] = useState('');
  const actionLockRef = useRef(false);
  const fileTabRef = useRef<HTMLButtonElement>(null);
  const textTabRef = useRef<HTMLButtonElement>(null);

  const {
    paired,
    peerName,
    canOffer,
    canSelect,
    dataOpen,
    canChooseDirectory,
    pendingFiles,
    snapshot,
    progress,
    resumeRequest,
    unfinishedRecords,
    remoteResumeFiles
  } = props;

  const phase = resolveWorkspaceState({
    paired,
    snapshot,
    progress,
    resumeRequest
  });

  const resetKey = `${paired}:${snapshot?.batchId ?? ''}:${phase}`;
  const reasonKey = `${snapshot?.batchId ?? ''}:${snapshot?.stage ?? ''}:${snapshot?.reason ?? ''}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  const [prevWorkspaceError, setPrevWorkspaceError] = useState(props.workspaceError);
  const [prevResumeError, setPrevResumeError] = useState(props.resumeError);
  const [prevReasonKey, setPrevReasonKey] = useState(reasonKey);

  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    setLocalError('');
    setLocalResumeError('');
  }

  if (prevWorkspaceError !== props.workspaceError) {
    setPrevWorkspaceError(props.workspaceError);
    if (props.workspaceError) setLocalError('');
  }

  if (prevResumeError !== props.resumeError) {
    setPrevResumeError(props.resumeError);
    setLocalResumeError('');
  }

  if (prevReasonKey !== reasonKey) {
    setPrevReasonKey(reasonKey);
    setDismissedReason('');
  }

  const selectTab = (nextTab: 'file' | 'text') => {
    if (nextTab !== tab) {
      setLocalError('');
      setTab(nextTab);
    }
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = resolveNextTab(tab, e.key);
    if (!next) return;
    e.preventDefault();
    selectTab(next);
    (next === 'file' ? fileTabRef : textTabRef).current?.focus();
  };

  const runLockedAction = (action: () => void | Promise<void>, fallbackCode: string) =>
    executeLockedWorkspaceAction(
      actionLockRef,
      action,
      fallbackCode,
      () => {
        setLocalError('');
        setBusyAction(true);
      },
      code => setLocalError(code),
      () => setBusyAction(false)
    );

  const runResumeAction = (action: () => void | Promise<void>, fallbackCode = 'RESUME_FAILED') =>
    executeLockedWorkspaceAction(
      actionLockRef,
      action,
      fallbackCode,
      () => {
        setLocalResumeError('');
        setBusyAction(true);
      },
      code => setLocalResumeError(code),
      () => setBusyAction(false)
    );

  const activeResumeError = props.resumeError || localResumeError;
  const handleDismissResumeError =
    props.onDismissResumeError || localResumeError
      ? () => {
          setLocalResumeError('');
          props.onDismissResumeError?.();
        }
      : undefined;

  const renderWorkspaceError = (errorCode: string, onDismissExtra?: () => void) => {
    if (!errorCode) return null;
    const canDismiss = Boolean(props.onDismissWorkspaceError || localError || onDismissExtra);
    return (
      <div role="alert" className="error workspace-error-banner" data-error-code={errorCode}>
        <span>{formatFriendlyError(errorCode, undefined, locale)}</span>
        {canDismiss && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setLocalError('');
              props.onDismissWorkspaceError?.();
              onDismissExtra?.();
            }}
          >
            {t.common.understood}
          </button>
        )}
      </div>
    );
  };

  if (phase === 'unpaired') {
    if (unfinishedRecords.length === 0 && !activeResumeError && !props.workspaceError) {
      return null;
    }
    return (
      <section className="transfer-workspace-unpaired" aria-label={t.workspace.unpairedAria}>
        <ResumeBanner
          records={unfinishedRecords}
          paired={false}
          canResume={false}
          busy={busyAction}
          error={activeResumeError}
          onResume={record => runResumeAction(() => props.onResumeRecord(record), 'RESUME_FAILED')}
          onDiscard={transferId =>
            runResumeAction(() => props.onDiscardRecord(transferId), 'RESUME_FAILED')
          }
          onDismissError={handleDismissResumeError}
        />
        {renderWorkspaceError(props.workspaceError)}
      </section>
    );
  }

  if (phase === 'resuming-sender' && resumeRequest) {
    return (
      <section className="transfer-workspace" aria-label={t.workspace.transferAria}>
        <ResumeSourcePrompt
          key={resumeRequest.manifest.transferId}
          record={resumeRequest}
          disabled={
            busyAction ||
            !(props.canAuthorizeResume ?? canOffer) ||
            !dataOpen ||
            progress?.stage !== 'awaiting-consent'
          }
          error={activeResumeError}
          wrongFileName={props.wrongFileName}
          onSelectAndResume={props.onSelectAndResume}
          onReject={() => void runResumeAction(props.onRejectResume, 'RESUME_FAILED')}
        />
      </section>
    );
  }

  const activeWorkspaceError = localError || props.workspaceError;

  if (phase === 'incoming-offer' && snapshot) {
    const totalSize = snapshot.entries.reduce((acc, e) => acc + e.size, 0);
    const snapshotReason = snapshot.reason === 'USER_CANCELLED' ? '' : (snapshot.reason ?? '');
    const visibleSnapshotReason =
      snapshotReason && snapshotReason !== dismissedReason ? snapshotReason : '';
    const incomingOfferError = activeWorkspaceError || visibleSnapshotReason;
    return (
      <section
        className="card incoming-offer-card"
        data-testid="incoming-offer-card"
        aria-label={t.workspace.transferAria}
      >
        <div className="incoming-offer-header">
          <span className="incoming-icon" aria-hidden="true">
            📥
          </span>
          <div>
            <h2>
              {format(t.workspace.incomingTitle, {
                peer: peerName || t.workspace.incomingFallbackPeer,
                count: snapshot.entries.length,
                unit: pluralFileUnit(locale, snapshot.entries.length)
              })}
            </h2>
            <p className="incoming-meta">
              {format(t.workspace.incomingTotalSize, {
                size: formatBytes(totalSize, locale)
              })}
            </p>
          </div>
        </div>
        <ul className="incoming-preview-list">
          {snapshot.entries.slice(0, 3).map(entry => (
            <li key={entry.transferId}>
              <span className="filename" data-testid="incoming-name">
                {entry.name}
              </span>
              <small>{formatBytes(entry.size, locale)}</small>
            </li>
          ))}
          {snapshot.entries.length > 3 && (
            <li className="incoming-more">
              {format(t.workspace.incomingMore, {
                count: snapshot.entries.length - 3
              })}
            </li>
          )}
        </ul>
        {!canChooseDirectory && totalSize > 524_288_000 && (
          <p className="notice warning-notice">{t.workspace.mobileSizeWarning}</p>
        )}
        {renderWorkspaceError(
          incomingOfferError,
          visibleSnapshotReason ? () => setDismissedReason(snapshotReason) : undefined
        )}
        <div className="actions">
          <button
            type="button"
            disabled={snapshot.stage === 'choosing-directory' || busyAction}
            onClick={() => {
              setDismissedReason('');
              void runLockedAction(props.onAcceptBatch, 'BATCH_FAILED');
            }}
          >
            {canChooseDirectory ? t.workspace.acceptChooseDir : t.workspace.acceptDownload}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busyAction || snapshot.stage === 'choosing-directory'}
            onClick={() => void runLockedAction(props.onRejectBatch, 'BATCH_FAILED')}
          >
            {t.common.reject}
          </button>
        </div>
      </section>
    );
  }

  if (phase === 'active') {
    return (
      <section className="transfer-workspace" aria-label={t.workspace.transferAria}>
        <ActiveTransferCard
          snapshot={snapshot}
          progress={progress}
          fileName={props.fileName}
          direction={props.direction}
          peerName={peerName}
          isPaused={props.isPaused}
          canOffer={canOffer}
          dataOpen={dataOpen}
          canChooseDirectory={canChooseDirectory}
          autoResumedNotice={props.autoResumedNotice}
          errorCode={
            props.workspaceError ||
            (!snapshot || snapshot.stage === 'stopped' ? props.resumeError : '') ||
            localError
          }
          onPause={props.onPause}
          onContinue={props.onContinue}
          onCancel={props.onCancel}
          onPreview={props.onPreview}
          onOpenFolder={props.onOpenFolder}
          onRetrySave={props.onRetrySave}
          onResumeQueue={props.onResumeQueue}
          onStartNew={props.onStartNew}
        />
      </section>
    );
  }

  return (
    <section className="transfer-workspace" aria-label={t.workspace.transferAria}>
      <ResumeBanner
        records={unfinishedRecords}
        remoteFiles={remoteResumeFiles}
        paired={true}
        canResume={canOffer && dataOpen}
        busy={busyAction}
        error={activeResumeError}
        onResume={record => runResumeAction(() => props.onResumeRecord(record), 'RESUME_FAILED')}
        onDiscard={transferId =>
          runResumeAction(() => props.onDiscardRecord(transferId), 'RESUME_FAILED')
        }
        onDismissError={handleDismissResumeError}
      />

      <div className="workspace-tabs" role="tablist" aria-label={t.workspace.tabsAria}>
        <button
          ref={fileTabRef}
          id="workspace-tab-file"
          type="button"
          role="tab"
          aria-selected={tab === 'file'}
          aria-controls="workspace-panel-file"
          tabIndex={tab === 'file' ? 0 : -1}
          className={`workspace-tab ${tab === 'file' ? 'is-active' : ''}`}
          onClick={() => selectTab('file')}
          onKeyDown={handleTabKeyDown}
        >
          {t.workspace.fileTab}
        </button>
        <button
          ref={textTabRef}
          id="workspace-tab-text"
          type="button"
          role="tab"
          aria-selected={tab === 'text'}
          aria-controls="workspace-panel-text"
          tabIndex={tab === 'text' ? 0 : -1}
          className={`workspace-tab ${tab === 'text' ? 'is-active' : ''}`}
          onClick={() => selectTab('text')}
          onKeyDown={handleTabKeyDown}
        >
          {t.workspace.textTab}
        </button>
      </div>

      {renderWorkspaceError(activeWorkspaceError)}

      {tab === 'file' ? (
        <div
          role="tabpanel"
          id="workspace-panel-file"
          aria-labelledby="workspace-tab-file"
          className="card workspace-panel"
        >
          <DropZone
            canOffer={canOffer}
            canSelect={canSelect}
            disabled={busyAction}
            onFilesSelected={props.onFilesSelected}
            pendingFiles={pendingFiles}
            onRemovePendingFile={props.onRemovePendingFile}
            onClearPendingFiles={props.onClearPendingFiles}
            onSendBatch={() => runLockedAction(props.onSendBatch, 'BATCH_OFFER_FAILED')}
          />
          <TextShareCard
            mode="toast"
            onSend={props.onSendText}
            lastReceivedText={props.lastReceivedText}
            ready={canOffer && dataOpen}
          />
        </div>
      ) : (
        <div role="tabpanel" id="workspace-panel-text" aria-labelledby="workspace-tab-text">
          <TextShareCard
            mode="tab"
            onSend={props.onSendText}
            lastReceivedText={props.lastReceivedText}
            ready={canOffer && dataOpen}
          />
        </div>
      )}
    </section>
  );
}
