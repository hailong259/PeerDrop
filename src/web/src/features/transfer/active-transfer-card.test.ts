import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import {
  ActiveTransferCard,
  decideCancelAction,
  resolveCardStageState
} from './ActiveTransferCard';
import type { BatchSnapshot } from './batch-types';
import type { TransferProgress } from './protocol-types';

const singleProgress: TransferProgress = {
  transferId: 't1',
  stage: 'transferring',
  bytesQueued: 524288,
  bytesReceived: 524288,
  durableOffset: 524288,
  totalBytes: 1048576,
  bytesPerSecond: 262144,
  etaSeconds: 2,
  updatedAt: Date.now()
};

describe('ActiveTransferCard', () => {
  it('renders exactly 1 progress element for a 1-file transfer with KB/MB units and no batch list', () => {
    const html = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b1',
          direction: 'send',
          stage: 'transferring',
          currentIndex: 0,
          entries: [
            {
              transferId: 't1',
              name: 'video.mp4',
              size: 1048576,
              stage: 'transferring',
              progress: singleProgress
            }
          ]
        },
        progress: singleProgress,
        direction: 'send',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    const progressMatches = html.match(/<progress\b/g) ?? [];
    expect(progressMatches).toHaveLength(1);
    expect(html).toContain('video.mp4');
    expect(html).toContain('512 KB / 1 MB');
    expect(html).toContain('50%');
    expect(html).not.toContain('auto-cleaned-badge');
    expect(html).not.toContain('mini-progress-bar');
  });

  it('renders exactly 1 overall progress element and collapses long multi-file lists', () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({
      transferId: `t${i}`,
      name: `file-${i + 1}.jpg`,
      size: 1048576,
      stage: (i === 0 ? 'saved' : i === 1 ? 'transferring' : 'queued') as
        'saved' | 'transferring' | 'queued',
      progress: i === 1 ? singleProgress : undefined
    }));
    const snapshot: BatchSnapshot = {
      batchId: 'b2',
      direction: 'receive',
      stage: 'transferring',
      currentIndex: 1,
      entries,
      folderName: 'Downloads'
    };
    const html = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot,
        progress: { ...singleProgress, transferId: 't1' },
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    const progressMatches = html.match(/<progress\b/g) ?? [];
    expect(progressMatches).toHaveLength(1);
    expect(html).toContain('View all 6 files');
    expect(html).toContain('Save folder: Downloads');
    expect(html).not.toContain('file-6.jpg');
    expect(html).not.toContain('mini-progress-bar');
  });

  it('renders all entries without toggle button when entries count is within collapse threshold', () => {
    const entries = Array.from({ length: 4 }, (_, i) => ({
      transferId: `t${i}`,
      name: `doc-${i + 1}.pdf`,
      size: 1048576,
      stage: (i === 0 ? 'saved' : i === 1 ? 'transferring' : 'queued') as
        'saved' | 'transferring' | 'queued',
      progress: i === 1 ? singleProgress : undefined
    }));
    const snapshot: BatchSnapshot = {
      batchId: 'b3',
      direction: 'send',
      stage: 'transferring',
      currentIndex: 1,
      entries
    };
    const html = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot,
        progress: { ...singleProgress, transferId: 't1' },
        direction: 'send',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(html).toContain('doc-1.pdf');
    expect(html).toContain('doc-4.pdf');
    expect(html).not.toContain('View all');
    expect(html).not.toContain('Show less');
  });

  it('renders plain consumer waiting state when receiver is waiting for sender to pick file on resume', () => {
    const html = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: { ...singleProgress, stage: 'awaiting-consent' },
        fileName: 'video.mp4',
        direction: 'receive',
        peerName: 'Laptop',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(html).toContain('Waiting for Laptop to re-select file');
    expect(html).toContain('50%');
    expect(html).toContain('Cancel resume');
  });

  it('renders batch completed summary for send and receive and start-new button', () => {
    const entries = [
      { transferId: 't1', name: 'a.jpg', size: 1048576, stage: 'saved' as const },
      { transferId: 't2', name: 'b.jpg', size: 1048576, stage: 'saved' as const }
    ];
    const sendHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: { batchId: 'b4', direction: 'send', stage: 'done', currentIndex: 1, entries },
        progress: { ...singleProgress, stage: 'saved', bytesReceived: 1048576 },
        direction: 'send',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {},
        onStartNew: () => {}
      })
    );
    expect(sendHtml).toContain('2/2 files sent · 2 MB');
    expect(sendHtml).toContain('100%');
    expect(sendHtml).toContain('Start new transfer');

    const receiveHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b5',
          direction: 'receive',
          stage: 'done',
          currentIndex: 1,
          entries,
          folderName: 'Photos'
        },
        progress: { ...singleProgress, stage: 'saved', bytesReceived: 1048576 },
        direction: 'receive',
        isPaused: false,
        canChooseDirectory: true,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {},
        onOpenFolder: () => {},
        onStartNew: () => {}
      })
    );
    expect(receiveHtml).toContain('2/2 files received · 2 MB');
    expect(receiveHtml).toContain('📂 Open save folder');
    expect(receiveHtml).toContain('Start new transfer');
  });

  it('renders retry save for stopped receiver with verified entry and resume queue for stopped sender', () => {
    const verifiedProgress: TransferProgress = {
      ...singleProgress,
      stage: 'verified',
      bytesReceived: 1048576
    };
    const receiverHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b6',
          direction: 'receive',
          stage: 'stopped',
          currentIndex: 0,
          entries: [
            {
              transferId: 't1',
              name: 'photo.png',
              size: 1048576,
              stage: 'verified',
              progress: verifiedProgress
            }
          ]
        },
        progress: verifiedProgress,
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {},
        onRetrySave: () => {}
      })
    );
    expect(receiverHtml).toContain('Choose folder &amp; save again');

    const senderHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b7',
          direction: 'send',
          stage: 'stopped',
          currentIndex: 0,
          entries: [
            {
              transferId: 't1',
              name: 'photo.png',
              size: 1048576,
              stage: 'failed',
              progress: { ...singleProgress, stage: 'failed' }
            }
          ]
        },
        progress: { ...singleProgress, stage: 'failed' },
        direction: 'send',
        isPaused: false,
        canOffer: true,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {},
        onResumeQueue: () => {}
      })
    );
    expect(senderHtml).toContain('Resume batch queue');
  });

  it('renders autoResumedNotice and friendly error message for errorCode', () => {
    const html = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: singleProgress,
        fileName: 'clip.mp4',
        direction: 'receive',
        isPaused: false,
        autoResumedNotice: 'Connection restored — resuming automatically',
        errorCode: 'CHANNEL_CLOSED',
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(html).toContain('✓ Connection restored — resuming automatically');
    expect(html).toContain('data-error-code="CHANNEL_CLOSED"');
    expect(html).toContain('The direct connection dropped temporarily.');
  });

  it('renders resume button and dashed speed when isPaused is true', () => {
    const html = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: { ...singleProgress, stage: 'paused', bytesPerSecond: 0, etaSeconds: null },
        fileName: 'archive.zip',
        direction: 'send',
        isPaused: true,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(html).toContain('▶ Resume');
    expect(html).toContain('Speed: —');
    expect(html).toContain('Paused');
  });

  it('also renders resume button and dashed speed when isPaused is true even if progress stage is transferring', () => {
    const html = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: singleProgress,
        fileName: 'archive.zip',
        direction: 'send',
        isPaused: true,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(html).toContain('▶ Resume');
    expect(html).toContain('Speed: —');
  });

  it('clamps percentages safely when totals are zero or non-finite', () => {
    const html = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: {
          ...singleProgress,
          bytesReceived: Number.NaN,
          totalBytes: 0,
          bytesPerSecond: Number.NaN,
          etaSeconds: Number.POSITIVE_INFINITY
        },
        fileName: 'empty.bin',
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(html).toContain('0%');
    expect(html).toContain('0 B / 0 B');
    expect(html).not.toContain('NaN');
  });

  it('decideCancelAction preserves partial data when waiting for sender resume with progress', () => {
    expect(decideCancelAction(true, true)).toEqual({ type: 'execute', keepPartial: true });
    expect(decideCancelAction(true, false)).toEqual({ type: 'execute', keepPartial: false });
    expect(decideCancelAction(false, false)).toEqual({ type: 'execute', keepPartial: false });
    expect(decideCancelAction(false, true)).toEqual({ type: 'confirm' });
  });

  it('resolveCardStageState handles stopped batches, standalone failures, stale progress, and receiver verified states', () => {
    const stoppedBatchState = resolveCardStageState({
      snapshot: {
        batchId: 'b-stop',
        direction: 'receive',
        stage: 'stopped',
        currentIndex: 0,
        entries: [{ transferId: 't1', name: 'a.bin', size: 1000, stage: 'failed' }]
      },
      progress: null,
      isSend: false,
      isPaused: false
    });
    expect(stoppedBatchState.isStopped).toBe(true);
    expect(stoppedBatchState.canCancel).toBe(true);
    expect(stoppedBatchState.effectiveStage).toBe('failed');

    const standaloneFailedState = resolveCardStageState({
      snapshot: null,
      progress: { ...singleProgress, stage: 'failed' },
      isSend: false,
      isPaused: false
    });
    expect(standaloneFailedState.isStopped).toBe(true);
    expect(standaloneFailedState.canStartNew).toBe(true);

    const cancelledOverrideState = resolveCardStageState({
      snapshot: {
        batchId: 'b-cancel',
        direction: 'send',
        stage: 'cancelled',
        currentIndex: 0,
        entries: [{ transferId: 't1', name: 'a.bin', size: 1000, stage: 'failed' }]
      },
      progress: { ...singleProgress, stage: 'failed' },
      isSend: true,
      isPaused: false
    });
    expect(cancelledOverrideState.isCancelled).toBe(true);
    expect(cancelledOverrideState.isStopped).toBe(false);
    expect(cancelledOverrideState.canPauseOrResume).toBe(false);
    expect(cancelledOverrideState.canStartNew).toBe(true);

    const receiverVerifiedState = resolveCardStageState({
      snapshot: null,
      progress: { ...singleProgress, stage: 'verified' },
      isSend: false,
      isPaused: false
    });
    expect(receiverVerifiedState.isDone).toBe(false);
    expect(receiverVerifiedState.canCancel).toBe(false);
    expect(receiverVerifiedState.canStartNew).toBe(false);

    const receiverVerifiedFailedState = resolveCardStageState({
      snapshot: null,
      progress: { ...singleProgress, stage: 'verified' },
      isSend: false,
      isPaused: false,
      hasError: true
    });
    expect(receiverVerifiedFailedState.isDone).toBe(false);
    expect(receiverVerifiedFailedState.canCancel).toBe(false);
    expect(receiverVerifiedFailedState.canStartNew).toBe(true);

    const senderVerifiedState = resolveCardStageState({
      snapshot: null,
      progress: { ...singleProgress, stage: 'verified' },
      isSend: true,
      isPaused: false
    });
    expect(senderVerifiedState.isDone).toBe(true);

    const withinBatchWaitingState = resolveCardStageState({
      snapshot: {
        batchId: 'b-wait',
        direction: 'receive',
        stage: 'transferring',
        currentIndex: 0,
        entries: [{ transferId: 't1', name: 'a.bin', size: 1000, stage: 'transferring' }]
      },
      progress: { ...singleProgress, stage: 'awaiting-consent' },
      isSend: false,
      isPaused: false
    });
    expect(withinBatchWaitingState.waitingForSenderResume).toBe(true);
    expect(withinBatchWaitingState.canPauseOrResume).toBe(false);
    expect(withinBatchWaitingState.activeStage).toBe(false);
  });

  it('hides pause button when snapshot is awaiting-consent and progress is null', () => {
    const html = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b-consent',
          direction: 'receive',
          stage: 'awaiting-consent',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'a.bin', size: 1000, stage: 'queued' }]
        },
        progress: null,
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(html).not.toContain('Pause');
    expect(html).not.toContain('▶ Resume');
  });

  it('renders stopped batch cancel button, standalone failed exit button, and disables pause/resume when dataOpen is false', () => {
    const stoppedBatchHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b-stop-ui',
          direction: 'receive',
          stage: 'stopped',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'a.bin', size: 1000, stage: 'failed' }]
        },
        progress: null,
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(stoppedBatchHtml).toContain('>Cancel<');

    const failedStandaloneHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: { ...singleProgress, stage: 'failed' },
        fileName: 'broken.bin',
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {},
        onStartNew: () => {}
      })
    );
    expect(failedStandaloneHtml).toContain('Start new transfer');

    const closedChannelPausedHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: singleProgress,
        fileName: 'paused.bin',
        direction: 'send',
        isPaused: true,
        dataOpen: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(closedChannelPausedHtml).toContain('data-stage="paused"');
    expect(closedChannelPausedHtml).toMatch(
      /<button type="button" class="secondary" disabled="">▶ Resume<\/button>/
    );

    const closedChannelActiveHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: singleProgress,
        fileName: 'active.bin',
        direction: 'send',
        isPaused: false,
        dataOpen: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(closedChannelActiveHtml).toMatch(
      /<button type="button" class="secondary" disabled="">⏸ Pause<\/button>/
    );
  });

  it('renders paused multi-file headline, consistent folder label, aria attributes, and suppresses USER_CANCELLED alert', () => {
    const entries = [
      { transferId: 't1', name: 'pic-1.jpg', size: 1048576, stage: 'saved' as const },
      {
        transferId: 't2',
        name: 'pic-2.jpg',
        size: 1048576,
        stage: 'transferring' as const,
        progress: singleProgress
      },
      { transferId: 't3', name: 'pic-3.jpg', size: 1048576, stage: 'queued' as const },
      { transferId: 't4', name: 'pic-4.jpg', size: 1048576, stage: 'queued' as const },
      { transferId: 't5', name: 'pic-5.jpg', size: 1048576, stage: 'queued' as const }
    ];
    const pausedBatchHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b-paused-batch',
          direction: 'receive',
          stage: 'transferring',
          currentIndex: 1,
          entries,
          folderName: 'Downloads'
        },
        progress: singleProgress,
        direction: 'receive',
        isPaused: true,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {},
        onPreview: () => {}
      })
    );
    expect(pausedBatchHtml).toContain('data-stage="paused"');
    expect(pausedBatchHtml).toContain('⏸ Paused · 1 / 5 files');
    expect(pausedBatchHtml).not.toContain('⬇ Receiving · 1 / 5 files');
    expect(pausedBatchHtml).toContain('aria-expanded="false"');
    expect(pausedBatchHtml).toContain('aria-label="Preview pic-1.jpg"');

    const viPausedHtml = renderToString(
      React.createElement(
        I18nProvider,
        { locale: 'vi' },
        React.createElement(ActiveTransferCard, {
          snapshot: {
            batchId: 'b-paused-vi',
            direction: 'receive',
            stage: 'transferring',
            currentIndex: 1,
            entries,
            folderName: 'Downloads'
          },
          progress: singleProgress,
          direction: 'receive',
          isPaused: true,
          onPause: () => {},
          onContinue: () => {},
          onCancel: async () => {}
        })
      )
    );
    expect(viPausedHtml).toContain('⏸ Đang tạm dừng · 1 / 5 file');

    const userCancelledHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b-user-cancel',
          direction: 'send',
          stage: 'cancelled',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'a.jpg', size: 1048576, stage: 'failed' }],
          reason: 'USER_CANCELLED'
        },
        progress: { ...singleProgress, stage: 'failed' },
        direction: 'send',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(userCancelledHtml).toContain('stage-cancelled');
    expect(userCancelledHtml).toContain('bar-cancelled');
    expect(userCancelledHtml).not.toContain('role="alert"');
    expect(userCancelledHtml).not.toContain('transfer-card-actions');

    const peerCancelledHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b-peer-cancel',
          direction: 'receive',
          stage: 'cancelled',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'a.jpg', size: 1048576, stage: 'failed' }],
          reason: 'PEER_CANCELLED'
        },
        progress: null,
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(peerCancelledHtml).toContain('data-error-code="PEER_CANCELLED"');
    expect(peerCancelledHtml).toContain('cancelled the transfer.');

    const receiverRejectedHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b-rx-reject',
          direction: 'receive',
          stage: 'rejected',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'a.jpg', size: 1048576, stage: 'queued' }],
          reason: 'USER_REJECTED'
        },
        progress: null,
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(receiverRejectedHtml).not.toContain('role="alert"');
    expect(receiverRejectedHtml).not.toContain('declined the transfer.');

    const senderRejectedHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b-tx-reject',
          direction: 'send',
          stage: 'rejected',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'a.jpg', size: 1048576, stage: 'queued' }],
          reason: 'USER_REJECTED'
        },
        progress: null,
        direction: 'send',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(senderRejectedHtml).toContain('data-error-code="USER_REJECTED"');
    expect(senderRejectedHtml).toContain('declined the transfer.');

    const singleFolderHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: {
          batchId: 'b-single-folder',
          direction: 'receive',
          stage: 'transferring',
          currentIndex: 0,
          entries: [
            {
              transferId: 't1',
              name: 'video.mp4',
              size: 1048576,
              stage: 'transferring',
              progress: singleProgress
            }
          ],
          folderName: 'Downloads'
        },
        progress: singleProgress,
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(singleFolderHtml).toContain('512 KB / 1 MB · Save folder: Downloads');

    const clampedSingleHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: { ...singleProgress, bytesReceived: 2_000_000 },
        fileName: 'video.mp4',
        direction: 'receive',
        isPaused: false,
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(clampedSingleHtml).toContain('1 MB / 1 MB');
    expect(clampedSingleHtml).toContain('100%');

    const waitingNoticeSuppressedHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: { ...singleProgress, stage: 'awaiting-consent' },
        fileName: 'video.mp4',
        direction: 'receive',
        peerName: 'Laptop',
        isPaused: false,
        autoResumedNotice: 'Connection restored',
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {}
      })
    );
    expect(waitingNoticeSuppressedHtml).toContain('Waiting for Laptop to re-select file');
    expect(waitingNoticeSuppressedHtml).not.toContain('auto-resumed-banner');

    const receiverVerifiedErrorHtml = renderToString(
      React.createElement(ActiveTransferCard, {
        snapshot: null,
        progress: { ...singleProgress, stage: 'verified' },
        fileName: 'resumed.bin',
        direction: 'receive',
        isPaused: false,
        errorCode: 'EXPORT_FAILED',
        onPause: () => {},
        onContinue: () => {},
        onCancel: async () => {},
        onStartNew: () => {}
      })
    );
    expect(receiverVerifiedErrorHtml).toContain('Start new transfer');
    expect(receiverVerifiedErrorHtml).not.toContain('>Cancel<');
    expect(receiverVerifiedErrorHtml).toContain('data-error-code="EXPORT_FAILED"');
  });
});
