import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import type { TransferRecord } from '../storage/storage-types';
import {
  TransferWorkspace,
  executeLockedWorkspaceAction,
  normalizeWorkspaceError,
  resolveNextTab,
  resolveWorkspaceState,
  type TransferWorkspaceProps
} from './TransferWorkspace';

const sampleRecord: TransferRecord = {
  schemaVersion: 1,
  manifest: {
    protocolVersion: 2,
    transferId: '550e8400-e29b-41d4-a716-446655440000',
    size: 400 * 1024 * 1024,
    fastFingerprint: 'a'.repeat(64),
    integrityBlockSize: 1048576,
    name: 'video-trip.mp4',
    mimeType: 'video/mp4',
    lastModified: 1
  },
  checkpoint: { durableOffset: 180 * 1024 * 1024, nextBlockIndex: 180 },
  stage: 'paused',
  updatedAt: 1,
  locator: '550e8400-e29b-41d4-a716-446655440000.partial'
};

const renderEn = (element: React.ReactElement) =>
  renderToString(React.createElement(I18nProvider, { locale: 'en' }, element));

describe('TransferWorkspace', () => {
  const baseProps: TransferWorkspaceProps = {
    paired: true,
    peerName: "Minh's iPhone",
    canOffer: true,
    canSelect: true,
    dataOpen: true,
    canChooseDirectory: true,
    pendingFiles: [] as File[],
    onFilesSelected: () => {},
    onRemovePendingFile: () => {},
    onClearPendingFiles: () => {},
    onSendBatch: async () => {},
    onSendText: async () => {},
    lastReceivedText: 'OTP: 123456',
    snapshot: null,
    progress: null,
    resumeRequest: null,
    unfinishedRecords: [],
    remoteResumeFiles: [],
    isPaused: false,
    onAcceptBatch: async () => {},
    onRejectBatch: () => {},
    onPause: () => {},
    onContinue: () => {},
    onCancel: async () => {},
    onResumeRecord: async () => {},
    onDiscardRecord: async () => {},
    onSelectAndResume: async () => {},
    onRejectResume: () => {},
    resumeError: '',
    workspaceError: ''
  };

  it('returns null when unpaired with nothing to show and separates resume vs workspace dismissal', () => {
    const emptyUnpairedHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        paired: false
      })
    );
    expect(emptyUnpairedHtml).toBe('');

    const html = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        paired: false,
        unfinishedRecords: [sampleRecord],
        resumeError: 'CHANNEL_CLOSED',
        onDismissResumeError: () => {}
      })
    );
    expect(html).toContain('transfer-workspace-unpaired');
    expect(html).toContain('data-testid="resume-banner-region"');
    expect(html).toContain('video-trip.mp4');
    expect(html).toContain('Pair again with the sender');
    expect(html).toContain('data-error-code="CHANNEL_CLOSED"');
    expect(html).toContain('Got it');
    expect(html).not.toContain('Send Files');
    expect(html).not.toContain('Choose files to send');

    const isolatedResumeErrHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        paired: false,
        unfinishedRecords: [sampleRecord],
        resumeError: 'CHANNEL_CLOSED',
        onDismissWorkspaceError: () => {}
      })
    );
    expect(isolatedResumeErrHtml).toContain('data-error-code="CHANNEL_CLOSED"');
    expect(isolatedResumeErrHtml).not.toContain('Got it');

    const workspaceErrHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        paired: false,
        workspaceError: 'STORAGE_UNSUPPORTED',
        onDismissWorkspaceError: () => {}
      })
    );
    expect(workspaceErrHtml).toContain('data-error-code="STORAGE_UNSUPPORTED"');
    expect(workspaceErrHtml).toContain('Got it');
  });

  it('shows WAI-ARIA file/text tabs, DropZone, compact incoming text toast, resume hints, and dismissible workspaceError when idle', () => {
    const html = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        unfinishedRecords: [sampleRecord],
        remoteResumeFiles: [
          { transferId: 't-remote', name: 'doc.pdf', size: 2048, durableOffset: 1024 }
        ],
        workspaceError: 'BATCH_FILE_LIMIT',
        onDismissWorkspaceError: () => {}
      })
    );
    expect(html).toContain('id="workspace-tab-file"');
    expect(html).toContain('id="workspace-tab-text"');
    expect(html).toContain('aria-controls="workspace-panel-file"');
    expect(html).toContain('aria-controls="workspace-panel-text"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('id="workspace-panel-file"');
    expect(html).toContain('aria-labelledby="workspace-tab-file"');
    expect(html).toContain('📁 Send Files');
    expect(html).toContain('💬 Send Message');
    expect(html).toContain('Choose files to send');
    expect(html).toContain('OTP: 123456');
    expect(html).toContain('copy-received-text-btn');
    expect(html).toContain('data-testid="resume-record"');
    expect(html).toContain('data-testid="remote-resume-hint"');
    expect(html).toContain('doc.pdf');
    expect(html).toContain('data-error-code="BATCH_FILE_LIMIT"');
    expect(html).toContain('Each batch can include at most 1,024 files.');
    expect(html).toContain('Got it');

    const viHtml = renderToString(
      React.createElement(
        I18nProvider,
        { locale: 'vi' },
        React.createElement(TransferWorkspace, {
          ...baseProps,
          workspaceError: 'BATCH_FILE_LIMIT'
        })
      )
    );
    expect(viHtml).toContain('📁 Gửi File');
    expect(viHtml).toContain('Mỗi lượt chỉ gửi tối đa 1.024 file.');

    const noDismissHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        lastReceivedText: null,
        workspaceError: 'BATCH_FILE_LIMIT'
      })
    );
    expect(noDismissHtml).not.toContain('copy-received-text-btn');
    expect(noDismissHtml).toContain('data-error-code="BATCH_FILE_LIMIT"');
    expect(noDismissHtml).not.toContain('Got it');
  });

  it('renders ResumeSourcePrompt instead of tabs/DropZone while sender is picking resume file and respects disabled gating', () => {
    const enabledHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        resumeRequest: sampleRecord,
        progress: {
          transferId: sampleRecord.manifest.transferId,
          stage: 'awaiting-consent',
          bytesQueued: 180 * 1024 * 1024,
          bytesReceived: 180 * 1024 * 1024,
          durableOffset: 180 * 1024 * 1024,
          totalBytes: sampleRecord.manifest.size,
          bytesPerSecond: null,
          etaSeconds: null,
          updatedAt: Date.now()
        }
      })
    );
    expect(enabledHtml).toContain('data-testid="resume-source-request"');
    expect(enabledHtml).toContain('video-trip.mp4');
    expect(enabledHtml).toMatch(
      /<input type="file" aria-label="Re-select file to resume sending"\/>/
    );
    expect(enabledHtml).not.toContain('Send Message');
    expect(enabledHtml).not.toContain('Choose files to send');

    const disabledHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        canOffer: false,
        resumeRequest: sampleRecord,
        progress: {
          transferId: sampleRecord.manifest.transferId,
          stage: 'preparing',
          bytesQueued: 180 * 1024 * 1024,
          bytesReceived: 180 * 1024 * 1024,
          durableOffset: 180 * 1024 * 1024,
          totalBytes: sampleRecord.manifest.size,
          bytesPerSecond: null,
          etaSeconds: null,
          updatedAt: Date.now()
        }
      })
    );
    expect(disabledHtml).toContain('data-testid="resume-source-request"');
    expect(disabledHtml).toMatch(
      /<input type="file" aria-label="Re-select file to resume sending" disabled=""\/>/
    );

    const authorizedActiveHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        canOffer: false,
        canAuthorizeResume: true,
        resumeRequest: sampleRecord,
        progress: {
          transferId: sampleRecord.manifest.transferId,
          stage: 'awaiting-consent',
          bytesQueued: 180 * 1024 * 1024,
          bytesReceived: 180 * 1024 * 1024,
          durableOffset: 180 * 1024 * 1024,
          totalBytes: sampleRecord.manifest.size,
          bytesPerSecond: null,
          etaSeconds: null,
          updatedAt: Date.now()
        }
      })
    );
    expect(authorizedActiveHtml).toMatch(
      /<input type="file" aria-label="Re-select file to resume sending"\/>/
    );

    const unauthorizedResumeHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        canOffer: false,
        canAuthorizeResume: false,
        resumeRequest: sampleRecord,
        progress: {
          transferId: sampleRecord.manifest.transferId,
          stage: 'awaiting-consent',
          bytesQueued: 180 * 1024 * 1024,
          bytesReceived: 180 * 1024 * 1024,
          durableOffset: 180 * 1024 * 1024,
          totalBytes: sampleRecord.manifest.size,
          bytesPerSecond: null,
          etaSeconds: null,
          updatedAt: Date.now()
        }
      })
    );
    expect(unauthorizedResumeHtml).toMatch(
      /<input type="file" aria-label="Re-select file to resume sending" disabled=""\/>/
    );

    const closedChannelResumeHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        canOffer: false,
        canAuthorizeResume: true,
        dataOpen: false,
        resumeRequest: sampleRecord,
        progress: {
          transferId: sampleRecord.manifest.transferId,
          stage: 'awaiting-consent',
          bytesQueued: 180 * 1024 * 1024,
          bytesReceived: 180 * 1024 * 1024,
          durableOffset: 180 * 1024 * 1024,
          totalBytes: sampleRecord.manifest.size,
          bytesPerSecond: null,
          etaSeconds: null,
          updatedAt: Date.now()
        }
      })
    );
    expect(closedChannelResumeHtml).toMatch(
      /<input type="file" aria-label="Re-select file to resume sending" disabled=""\/>/
    );

    const preparingResumeHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        canOffer: false,
        canAuthorizeResume: true,
        resumeRequest: sampleRecord,
        progress: {
          transferId: sampleRecord.manifest.transferId,
          stage: 'preparing',
          bytesQueued: 180 * 1024 * 1024,
          bytesReceived: 180 * 1024 * 1024,
          durableOffset: 180 * 1024 * 1024,
          totalBytes: sampleRecord.manifest.size,
          bytesPerSecond: null,
          etaSeconds: null,
          updatedAt: Date.now()
        }
      })
    );
    expect(preparingResumeHtml).toMatch(
      /<input type="file" aria-label="Re-select file to resume sending" disabled=""\/>/
    );
  });

  it('renders incoming offer card with desktop vs mobile button labels, >3 overflow, >500MB warning, choosing-directory disabled state, and snapshot.reason errors', () => {
    const fiveEntries = Array.from({ length: 5 }, (_, i) => ({
      transferId: `t-${i}`,
      name: `img-${i + 1}.png`,
      size: 200 * 1024 * 1024,
      stage: 'queued' as const
    }));

    const desktopHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        canChooseDirectory: true,
        snapshot: {
          batchId: 'b1',
          direction: 'receive',
          stage: 'awaiting-consent',
          currentIndex: 0,
          entries: fiveEntries,
          reason: 'DIRECTORY_PICK_FAILED'
        }
      })
    );
    expect(desktopHtml).toContain('data-testid="incoming-offer-card"');
    expect(desktopHtml).toContain('Minh&#x27;s iPhone wants to send 5 files');
    expect(desktopHtml).toContain('Total size: 1,000 MB');
    expect(desktopHtml).toContain('img-1.png');
    expect(desktopHtml).toContain('img-3.png');
    expect(desktopHtml).not.toContain('img-4.png');
    expect(desktopHtml).toContain('+ 2 more files...');
    expect(desktopHtml).toContain('Choose Save Folder &amp; Accept');
    expect(desktopHtml).not.toContain('Accept &amp; Download');
    expect(desktopHtml).not.toContain('500 MB');
    expect(desktopHtml).not.toContain('Choose files to send');
    expect(desktopHtml).not.toContain('Send Message');
    expect(desktopHtml).toContain('data-error-code="DIRECTORY_PICK_FAILED"');
    expect(desktopHtml).toContain('Could not open folder picker');
    expect(desktopHtml).toContain('Got it');

    const mobileBigHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        peerName: undefined,
        canChooseDirectory: false,
        workspaceError: 'DIRECTORY_PERMISSION_DENIED',
        onDismissWorkspaceError: () => {},
        snapshot: {
          batchId: 'b2',
          direction: 'receive',
          stage: 'choosing-directory',
          currentIndex: 0,
          entries: fiveEntries
        }
      })
    );
    expect(mobileBigHtml).toContain('Remote peer wants to send 5 files');
    expect(mobileBigHtml).toContain('This batch exceeds 500 MB');
    expect(mobileBigHtml).toContain('Accept &amp; Download');
    expect(mobileBigHtml).toMatch(
      /<button type="button" disabled="">Accept &amp; Download<\/button>/
    );
    expect(mobileBigHtml).toMatch(
      /<button type="button" class="secondary" disabled="">Decline<\/button>/
    );
    expect(mobileBigHtml).toContain('data-error-code="DIRECTORY_PERMISSION_DENIED"');
    expect(mobileBigHtml).toContain('Got it');
  });

  it('renders ActiveTransferCard for active/finished transfers, propagates standalone resumeError fallback, and returns receiver pre-accept rejection to idle', () => {
    const activeBatchHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        snapshot: {
          batchId: 'b-active',
          direction: 'send',
          stage: 'transferring',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'clip.mp4', size: 1048576, stage: 'transferring' }]
        },
        progress: {
          transferId: 't1',
          stage: 'transferring',
          bytesQueued: 524288,
          bytesReceived: 524288,
          durableOffset: 524288,
          totalBytes: 1048576,
          bytesPerSecond: 1024,
          etaSeconds: 512,
          updatedAt: Date.now()
        }
      })
    );
    expect(activeBatchHtml).toContain('data-testid="active-transfer-card"');
    expect(activeBatchHtml).toContain('clip.mp4');
    expect(activeBatchHtml).not.toContain('Send Message');
    expect(activeBatchHtml).not.toContain('Choose files to send');

    const resumedSendingHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        resumeRequest: sampleRecord,
        progress: {
          transferId: sampleRecord.manifest.transferId,
          stage: 'transferring',
          bytesQueued: 200 * 1024 * 1024,
          bytesReceived: 200 * 1024 * 1024,
          durableOffset: 200 * 1024 * 1024,
          totalBytes: sampleRecord.manifest.size,
          bytesPerSecond: 1048576,
          etaSeconds: 200,
          updatedAt: Date.now()
        }
      })
    );
    expect(resumedSendingHtml).toContain('data-testid="active-transfer-card"');
    expect(resumedSendingHtml).not.toContain('data-testid="resume-source-request"');

    const standaloneResumeFailHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        resumeRequest: sampleRecord,
        resumeError: 'CHANNEL_CLOSED',
        progress: {
          transferId: sampleRecord.manifest.transferId,
          stage: 'failed',
          bytesQueued: 180 * 1024 * 1024,
          bytesReceived: 180 * 1024 * 1024,
          durableOffset: 180 * 1024 * 1024,
          totalBytes: sampleRecord.manifest.size,
          bytesPerSecond: null,
          etaSeconds: null,
          updatedAt: Date.now()
        }
      })
    );
    expect(standaloneResumeFailHtml).toContain('data-testid="active-transfer-card"');
    expect(standaloneResumeFailHtml).toContain('data-error-code="CHANNEL_CLOSED"');

    const receiverRejectedHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        snapshot: {
          batchId: 'b-rx-reject',
          direction: 'receive',
          stage: 'rejected',
          currentIndex: 0,
          reason: 'USER_REJECTED',
          entries: [{ transferId: 't1', name: 'doc.pdf', size: 1024, stage: 'queued' }]
        }
      })
    );
    expect(receiverRejectedHtml).toContain('Choose files to send');
    expect(receiverRejectedHtml).not.toContain('data-testid="active-transfer-card"');
    expect(receiverRejectedHtml).not.toContain('declined the transfer');

    const finishedHtml = renderEn(
      React.createElement(TransferWorkspace, {
        ...baseProps,
        snapshot: {
          batchId: 'b-done',
          direction: 'receive',
          stage: 'done',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'done.zip', size: 1024, stage: 'saved' }]
        }
      })
    );
    expect(finishedHtml).toContain('data-testid="active-transfer-card"');
    expect(finishedHtml).toContain('data-stage="done"');
    expect(finishedHtml).not.toContain('Choose files to send');
  });

  it('resolveWorkspaceState, resolveNextTab, normalizeWorkspaceError, and executeLockedWorkspaceAction cover full matrix and locks', async () => {
    const mkProgress = (
      transferId: string,
      stage: NonNullable<TransferWorkspaceProps['progress']>['stage']
    ) => ({
      transferId,
      stage,
      bytesQueued: 0,
      bytesReceived: 0,
      durableOffset: 0,
      totalBytes: 100,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: 1
    });

    expect(
      resolveWorkspaceState({ paired: false, snapshot: null, progress: null, resumeRequest: null })
    ).toBe('unpaired');
    expect(
      resolveWorkspaceState({ paired: true, snapshot: null, progress: null, resumeRequest: null })
    ).toBe('idle');
    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: null,
        progress: mkProgress('x', 'idle'),
        resumeRequest: null
      })
    ).toBe('idle');

    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: null,
        progress: mkProgress(sampleRecord.manifest.transferId, 'awaiting-consent'),
        resumeRequest: sampleRecord
      })
    ).toBe('resuming-sender');

    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: null,
        progress: mkProgress(sampleRecord.manifest.transferId, 'preparing'),
        resumeRequest: sampleRecord
      })
    ).toBe('resuming-sender');

    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: null,
        progress: mkProgress('other-transfer-id', 'awaiting-consent'),
        resumeRequest: sampleRecord
      })
    ).toBe('active');

    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: null,
        progress: mkProgress(sampleRecord.manifest.transferId, 'transferring'),
        resumeRequest: sampleRecord
      })
    ).toBe('active');

    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: {
          batchId: 'b-offer',
          direction: 'receive',
          stage: 'awaiting-consent',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'a.bin', size: 10, stage: 'queued' }]
        },
        progress: null,
        resumeRequest: null
      })
    ).toBe('incoming-offer');

    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: {
          batchId: 'b-rx-rejected',
          direction: 'receive',
          stage: 'rejected',
          currentIndex: 0,
          reason: 'USER_REJECTED',
          entries: [{ transferId: 't1', name: 'a.bin', size: 10, stage: 'queued' }]
        },
        progress: null,
        resumeRequest: null
      })
    ).toBe('idle');

    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: {
          batchId: 'b-rx-cancelled-pre',
          direction: 'receive',
          stage: 'cancelled',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'a.bin', size: 10, stage: 'queued' }]
        },
        progress: mkProgress('t1', 'idle'),
        resumeRequest: null
      })
    ).toBe('idle');

    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: {
          batchId: 'b-rx-cancelled-post',
          direction: 'receive',
          stage: 'cancelled',
          currentIndex: 0,
          entries: [{ transferId: 't1', name: 'a.bin', size: 10, stage: 'failed' }]
        },
        progress: null,
        resumeRequest: null
      })
    ).toBe('active');

    expect(
      resolveWorkspaceState({
        paired: true,
        snapshot: {
          batchId: 'b-tx-rejected',
          direction: 'send',
          stage: 'rejected',
          currentIndex: 0,
          reason: 'USER_REJECTED',
          entries: [{ transferId: 't1', name: 'a.bin', size: 10, stage: 'queued' }]
        },
        progress: null,
        resumeRequest: null
      })
    ).toBe('active');

    expect(resolveNextTab('file', 'ArrowRight')).toBe('text');
    expect(resolveNextTab('file', 'ArrowLeft')).toBe('text');
    expect(resolveNextTab('text', 'ArrowLeft')).toBe('file');
    expect(resolveNextTab('text', 'ArrowRight')).toBe('file');
    expect(resolveNextTab('text', 'Home')).toBe('file');
    expect(resolveNextTab('file', 'End')).toBe('text');
    expect(resolveNextTab('file', 'Enter')).toBeNull();

    const notAllowedErr = new Error('Permission denied');
    notAllowedErr.name = 'NotAllowedError';
    expect(normalizeWorkspaceError(notAllowedErr, 'BATCH_FAILED')).toBe(
      'DIRECTORY_PERMISSION_DENIED'
    );
    expect(normalizeWorkspaceError(new Error('BATCH_OFFER_FAILED'), 'BATCH_FAILED')).toBe(
      'BATCH_OFFER_FAILED'
    );
    expect(normalizeWorkspaceError('unexpected', 'BATCH_FAILED')).toBe('BATCH_FAILED');

    const lockRef = { current: false };
    let calls = 0;
    let release!: () => void;
    const pendingGate = new Promise<void>(resolve => {
      release = resolve;
    });
    const errors: string[] = [];

    const first = executeLockedWorkspaceAction(
      lockRef,
      async () => {
        calls++;
        await pendingGate;
        const err = new Error('denied');
        err.name = 'NotAllowedError';
        throw err;
      },
      'BATCH_FAILED',
      () => {},
      code => errors.push(code)
    );
    const second = executeLockedWorkspaceAction(
      lockRef,
      async () => {
        calls++;
      },
      'BATCH_FAILED',
      () => {},
      code => errors.push(code)
    );

    expect(calls).toBe(1);
    release();
    await Promise.all([first, second]);
    expect(lockRef.current).toBe(false);
    expect(errors).toEqual(['DIRECTORY_PERMISSION_DENIED']);
  });
});
