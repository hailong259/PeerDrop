import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import type { TransferRecord } from '../storage/storage-types';
import { ResumeBanner } from './ResumeBanner';
import { ResumeSourcePrompt } from './ResumeSourcePrompt';
import { clampedResumePercent, formatFriendlyError } from './resume-errors';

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

describe('Resume UI & friendly errors', () => {
  it('formats SOURCE_MISMATCH with exact file context and maps known/unknown/inherited error codes', () => {
    const msg = formatFriendlyError('SOURCE_MISMATCH', {
      wrongFileName: 'draft.mp4',
      expectedName: 'video-trip.mp4',
      expectedSize: 400 * 1024 * 1024
    });
    expect(msg).toContain('draft.mp4');
    expect(msg).toContain('video-trip.mp4');
    expect(msg).toContain('400 MB');

    const sameNameMsg = formatFriendlyError('SOURCE_MISMATCH', {
      wrongFileName: 'video-trip.mp4',
      expectedName: 'video-trip.mp4',
      expectedSize: 400 * 1024 * 1024
    });
    expect(sameNameMsg).toContain('same name');
    expect(sameNameMsg).toContain('video-trip.mp4');
    expect(sameNameMsg).toContain('400 MB');

    const expectedOnlyMsg = formatFriendlyError('SOURCE_MISMATCH', {
      expectedName: 'video-trip.mp4',
      expectedSize: 400 * 1024 * 1024
    });
    expect(expectedOnlyMsg).toContain('video-trip.mp4');
    expect(expectedOnlyMsg).toContain('400 MB');

    expect(formatFriendlyError('SOURCE_MISMATCH')).toContain('does not match');
    expect(formatFriendlyError('PARTIAL_NOT_FOUND')).toContain('no longer in browser storage');
    expect(formatFriendlyError('RELAY_LIMIT_EXCEEDED')).toContain('300 MB');
    expect(formatFriendlyError('TRANSFER_BUSY')).toContain('Another file transfer is active');
    expect(formatFriendlyError('STORAGE_QUOTA_EXCEEDED')).toContain('temporary storage is full');
    expect(formatFriendlyError('DIRECTORY_PERMISSION_DENIED')).toContain('Write permission');
    expect(formatFriendlyError('CHANNEL_CLOSED')).toContain('dropped temporarily');
    expect(formatFriendlyError('PEER_CANCELLED')).toContain('cancelled the transfer');
    expect(formatFriendlyError('DISK_BUSY')).toContain('busy finishing');
    expect(formatFriendlyError('DIRECTORY_PICK_FAILED')).toContain('folder picker');
    expect(formatFriendlyError('BATCH_NO_VALID_FILES')).toContain('No valid files to send');
    expect(formatFriendlyError('toString')).toContain('Could not complete the operation');
    expect(formatFriendlyError('UNKNOWN_CODE_123')).toContain('Could not complete the operation');
    expect(formatFriendlyError('CHANNEL_CLOSED', undefined, 'vi')).toContain('tạm thời bị ngắt');

    expect(clampedResumePercent(180 * 1024 * 1024, 400 * 1024 * 1024)).toBe(45);
    expect(clampedResumePercent(1000, 1000)).toBe(99);
    expect(clampedResumePercent(-50, 1000)).toBe(0);
    expect(clampedResumePercent(100, 0)).toBe(0);
    expect(clampedResumePercent(Number.NaN, 1000)).toBe(0);
  });

  it('ResumeBanner renders null when empty and displays pre-pair guidance vs Continue button states when paired', () => {
    const emptyHtml = renderEn(
      React.createElement(ResumeBanner, {
        records: [],
        paired: true,
        canResume: true,
        busy: false,
        onResume: async () => {},
        onDiscard: async () => {}
      })
    );
    expect(emptyHtml).toBe('');

    const unpairedHtml = renderEn(
      React.createElement(ResumeBanner, {
        records: [sampleRecord],
        paired: false,
        canResume: false,
        busy: false,
        onResume: async () => {},
        onDiscard: async () => {}
      })
    );
    expect(unpairedHtml).toContain('data-testid="resume-banner-region"');
    expect(unpairedHtml).toContain('data-testid="resume-record"');
    expect(unpairedHtml).toContain('video-trip.mp4');
    expect(unpairedHtml).toContain('45%');
    expect(unpairedHtml).toContain('Pair again with the sender');
    expect(unpairedHtml).not.toContain('>Resume download<');

    const pairedHtml = renderEn(
      React.createElement(ResumeBanner, {
        records: [sampleRecord],
        paired: true,
        canResume: true,
        busy: false,
        onResume: async () => {},
        onDiscard: async () => {}
      })
    );
    expect(pairedHtml).toContain('Resume download');
    expect(pairedHtml).toContain('Delete');

    const viPairedHtml = renderToString(
      React.createElement(
        I18nProvider,
        { locale: 'vi' },
        React.createElement(ResumeBanner, {
          records: [sampleRecord],
          paired: true,
          canResume: true,
          busy: false,
          onResume: async () => {},
          onDiscard: async () => {}
        })
      )
    );
    expect(viPairedHtml).toContain('Tiếp tục tải');

    const cannotResumeHtml = renderEn(
      React.createElement(ResumeBanner, {
        records: [sampleRecord],
        paired: true,
        canResume: false,
        busy: false,
        onResume: async () => {},
        onDiscard: async () => {}
      })
    );
    expect(cannotResumeHtml).toMatch(/<button type="button" disabled="">Resume download<\/button>/);
    expect(cannotResumeHtml).toMatch(/<button type="button" class="secondary">Delete<\/button>/);

    const busyHtml = renderEn(
      React.createElement(ResumeBanner, {
        records: [sampleRecord],
        paired: true,
        canResume: true,
        busy: true,
        onResume: async () => {},
        onDiscard: async () => {}
      })
    );
    expect(busyHtml).toMatch(/<button type="button" disabled="">Resume download<\/button>/);
    expect(busyHtml).toMatch(
      /<button type="button" class="secondary" disabled="">Delete<\/button>/
    );
  });

  it('ResumeBanner displays deduplicated remote resume hints and error banner across paired/unpaired states', () => {
    const html = renderEn(
      React.createElement(ResumeBanner, {
        records: [],
        remoteFiles: [
          { transferId: 't1', name: 'a.mp4', size: 1000, durableOffset: 250 },
          { transferId: 't2', name: 'b.mp4', size: 1000, durableOffset: 500 },
          { transferId: 't3', name: 'c.mp4', size: 1000, durableOffset: 100 }
        ],
        paired: true,
        canResume: true,
        busy: false,
        error: 'PARTIAL_NOT_FOUND',
        onResume: async () => {},
        onDiscard: async () => {},
        onDismissError: () => {}
      })
    );
    expect(html).toContain('data-testid="remote-resume-hint"');
    expect(html).toContain('a.mp4');
    expect(html).toContain('25%');
    expect(html).toContain('+ 1 more files');
    expect(html).toContain('data-error-code="PARTIAL_NOT_FOUND"');
    expect(html).toContain('Got it');

    const unpairedRemoteHtml = renderEn(
      React.createElement(ResumeBanner, {
        records: [],
        remoteFiles: [{ transferId: 't1', name: 'a.mp4', size: 1000, durableOffset: 250 }],
        paired: false,
        canResume: false,
        busy: false,
        onResume: async () => {},
        onDiscard: async () => {}
      })
    );
    expect(unpairedRemoteHtml).toBe('');

    const unpairedErrorHtml = renderEn(
      React.createElement(ResumeBanner, {
        records: [],
        paired: false,
        canResume: false,
        busy: false,
        error: 'CHANNEL_CLOSED',
        onResume: async () => {},
        onDiscard: async () => {}
      })
    );
    expect(unpairedErrorHtml).toContain('role="alert"');
    expect(unpairedErrorHtml).toContain('data-error-code="CHANNEL_CLOSED"');
    expect(unpairedErrorHtml).toContain('dropped temporarily');
    expect(unpairedErrorHtml).not.toContain('Got it');

    const mixedHtml = renderEn(
      React.createElement(ResumeBanner, {
        records: [sampleRecord],
        remoteFiles: [
          {
            transferId: sampleRecord.manifest.transferId,
            name: 'video-trip.mp4',
            size: sampleRecord.manifest.size,
            durableOffset: sampleRecord.checkpoint.durableOffset
          },
          { transferId: 't2', name: 'remote-only.mp4', size: 1000, durableOffset: 500 }
        ],
        paired: true,
        canResume: true,
        busy: false,
        onResume: async () => {},
        onDiscard: async () => {}
      })
    );
    expect(mixedHtml).toContain('data-testid="resume-record"');
    expect(mixedHtml).toContain('data-testid="remote-resume-hint"');
    expect(mixedHtml).toContain('Peer has 1 incomplete file');
    expect(mixedHtml).toContain('remote-only.mp4');
    expect(mixedHtml).not.toContain(
      'Waiting for peer to click Resume</p><p class="resume-banner-meta"><strong class="filename">video-trip.mp4'
    );
    expect(mixedHtml).toContain('50% — Waiting for peer to click Resume');
  });

  it('ResumeSourcePrompt uses 1-tap file picker, distinct aria-labels, disabled states, and error rendering', () => {
    const html = renderEn(
      React.createElement(ResumeSourcePrompt, {
        record: sampleRecord,
        disabled: false,
        error: 'SOURCE_MISMATCH',
        wrongFileName: 'wrong.mp4',
        onSelectAndResume: async () => {},
        onReject: () => {}
      })
    );
    expect(html).toContain('data-testid="resume-source-request"');
    expect(html).toContain('aria-label="Request to re-select source file"');
    expect(html).toContain('aria-label="Re-select file to resume sending"');
    expect(html).toContain('video-trip.mp4');
    expect(html).toContain('45%');
    expect(html).toContain('remaining 55%');
    expect(html).toContain('Re-select file to resume sending');
    expect(html).toContain('wrong.mp4');
    expect(html).toContain('Decline resume');
    expect(html).toContain('role="alert"');

    const disabledNoErrorHtml = renderEn(
      React.createElement(ResumeSourcePrompt, {
        record: sampleRecord,
        disabled: true,
        error: '',
        onSelectAndResume: async () => {},
        onReject: () => {}
      })
    );
    expect(disabledNoErrorHtml).toMatch(
      /<input type="file" aria-label="Re-select file to resume sending" disabled=""\/>/
    );
    expect(disabledNoErrorHtml).toMatch(
      /<button type="button" class="secondary">Decline resume<\/button>/
    );
    expect(disabledNoErrorHtml).not.toContain('role="alert"');
  });
});
