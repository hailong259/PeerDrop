import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';
import { formatFriendlyError } from './resume-errors';
import { ResumeBanner } from './ResumeBanner';
import { ResumeSourcePrompt } from './ResumeSourcePrompt';
import type { TransferRecord } from '../storage/storage-types';

const sampleRecord: TransferRecord = {
  schemaVersion: 1,
  manifest: {
    protocolVersion: 2,
    transferId: '550e8400-e29b-41d4-a716-446655440000',
    size: 400 * 1024 * 1024,
    fastFingerprint: 'a'.repeat(64),
    integrityBlockSize: 1048576,
    name: 'video-du-lich.mp4',
    mimeType: 'video/mp4',
    lastModified: 1
  },
  checkpoint: { durableOffset: 180 * 1024 * 1024, nextBlockIndex: 180 },
  stage: 'paused',
  updatedAt: 1,
  locator: '550e8400-e29b-41d4-a716-446655440000.partial'
};

describe('Resume UI & friendly errors', () => {
  it('formats SOURCE_MISMATCH with exact file context and maps known/unknown error codes', () => {
    const msg = formatFriendlyError('SOURCE_MISMATCH', {
      wrongFileName: 'ban-nhap.mp4',
      expectedName: 'video-du-lich.mp4',
      expectedSize: 400 * 1024 * 1024
    });
    expect(msg).toContain('ban-nhap.mp4');
    expect(msg).toContain('video-du-lich.mp4');
    expect(msg).toContain('400 MB');
    expect(formatFriendlyError('SOURCE_MISMATCH')).toContain('File vừa chọn không khớp');
    expect(formatFriendlyError('PARTIAL_NOT_FOUND')).toContain('không còn trên trình duyệt');
    expect(formatFriendlyError('RELAY_LIMIT_EXCEEDED')).toContain('300 MB');
    expect(formatFriendlyError('UNKNOWN_CODE_123')).toContain('Không thể hoàn tất thao tác');
  });

  it('ResumeBanner renders null when empty and displays pre-pair guidance vs Continue button when paired', () => {
    const emptyHtml = renderToString(React.createElement(ResumeBanner, {
      records: [],
      paired: true,
      canResume: true,
      busy: false,
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(emptyHtml).toBe('');

    const unpairedHtml = renderToString(React.createElement(ResumeBanner, {
      records: [sampleRecord],
      paired: false,
      canResume: false,
      busy: false,
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(unpairedHtml).toContain('data-testid="resume-banner-region"');
    expect(unpairedHtml).toContain('data-testid="resume-record"');
    expect(unpairedHtml).toContain('video-du-lich.mp4');
    expect(unpairedHtml).toContain('45%');
    expect(unpairedHtml).toContain('Hãy ghép đôi lại với máy gửi');
    expect(unpairedHtml).not.toContain('>Tiếp tục tải<');

    const pairedHtml = renderToString(React.createElement(ResumeBanner, {
      records: [sampleRecord],
      paired: true,
      canResume: true,
      busy: false,
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(pairedHtml).toContain('Tiếp tục tải');
    expect(pairedHtml).toContain('Xóa');
  });

  it('ResumeBanner displays remote resume hint and error banner when present', () => {
    const html = renderToString(React.createElement(ResumeBanner, {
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
    }));
    expect(html).toContain('data-testid="remote-resume-hint"');
    expect(html).toContain('a.mp4');
    expect(html).toContain('25%');
    expect(html).toContain('+ 1 file khác');
    expect(html).toContain('data-error-code="PARTIAL_NOT_FOUND"');
    expect(html).toContain('Đã hiểu');

    const unpairedRemoteHtml = renderToString(React.createElement(ResumeBanner, {
      records: [],
      remoteFiles: [{ transferId: 't1', name: 'a.mp4', size: 1000, durableOffset: 250 }],
      paired: false,
      canResume: false,
      busy: false,
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(unpairedRemoteHtml).toBe('');
  });

  it('ResumeSourcePrompt uses 1-tap file picker with no second confirm button and renders mismatch error', () => {
    const html = renderToString(React.createElement(ResumeSourcePrompt, {
      record: sampleRecord,
      disabled: false,
      error: 'SOURCE_MISMATCH',
      wrongFileName: 'wrong.mp4',
      onSelectAndResume: async () => {},
      onReject: () => {}
    }));
    expect(html).toContain('data-testid="resume-source-request"');
    expect(html).toContain('video-du-lich.mp4');
    expect(html).toContain('45%');
    expect(html).toContain('55% còn lại');
    expect(html).not.toContain('Kiểm tra nguồn và tiếp tục');
    expect(html).toContain('Chọn lại file để gửi tiếp');
    expect(html).toContain('wrong.mp4');
    expect(html).toContain('Không tiếp tục');
  });
});
