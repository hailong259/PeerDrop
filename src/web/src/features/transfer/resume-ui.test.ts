import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';
import { clampedResumePercent, formatFriendlyError } from './resume-errors';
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
  it('formats SOURCE_MISMATCH with exact file context and maps known/unknown/inherited error codes', () => {
    const msg = formatFriendlyError('SOURCE_MISMATCH', {
      wrongFileName: 'ban-nhap.mp4',
      expectedName: 'video-du-lich.mp4',
      expectedSize: 400 * 1024 * 1024
    });
    expect(msg).toContain('ban-nhap.mp4');
    expect(msg).toContain('video-du-lich.mp4');
    expect(msg).toContain('400 MB');

    const sameNameMsg = formatFriendlyError('SOURCE_MISMATCH', {
      wrongFileName: 'video-du-lich.mp4',
      expectedName: 'video-du-lich.mp4',
      expectedSize: 400 * 1024 * 1024
    });
    expect(sameNameMsg).toContain('cùng tên');
    expect(sameNameMsg).toContain('video-du-lich.mp4');
    expect(sameNameMsg).toContain('400 MB');

    const expectedOnlyMsg = formatFriendlyError('SOURCE_MISMATCH', {
      expectedName: 'video-du-lich.mp4',
      expectedSize: 400 * 1024 * 1024
    });
    expect(expectedOnlyMsg).toContain('video-du-lich.mp4');
    expect(expectedOnlyMsg).toContain('400 MB');

    expect(formatFriendlyError('SOURCE_MISMATCH')).toContain('File vừa chọn không khớp');
    expect(formatFriendlyError('PARTIAL_NOT_FOUND')).toContain('không còn trên trình duyệt');
    expect(formatFriendlyError('RELAY_LIMIT_EXCEEDED')).toContain('300 MB');
    expect(formatFriendlyError('TRANSFER_BUSY')).toContain('lượt truyền file khác');
    expect(formatFriendlyError('STORAGE_QUOTA_EXCEEDED')).toContain('hết dung lượng lưu trữ tạm');
    expect(formatFriendlyError('DIRECTORY_PERMISSION_DENIED')).toContain('quyền lưu vào thư mục');
    expect(formatFriendlyError('CHANNEL_CLOSED')).toContain('tạm thời bị ngắt');
    expect(formatFriendlyError('PEER_CANCELLED')).toContain('đã hủy lượt truyền');
    expect(formatFriendlyError('DISK_BUSY')).toContain('đang bận');
    expect(formatFriendlyError('DIRECTORY_PICK_FAILED')).toContain('chọn thư mục lưu');
    expect(formatFriendlyError('BATCH_NO_VALID_FILES')).toContain('Không có file hợp lệ để gửi');
    expect(formatFriendlyError('toString')).toContain('Không thể hoàn tất thao tác');
    expect(formatFriendlyError('UNKNOWN_CODE_123')).toContain('Không thể hoàn tất thao tác');

    expect(clampedResumePercent(180 * 1024 * 1024, 400 * 1024 * 1024)).toBe(45);
    expect(clampedResumePercent(1000, 1000)).toBe(99);
    expect(clampedResumePercent(-50, 1000)).toBe(0);
    expect(clampedResumePercent(100, 0)).toBe(0);
    expect(clampedResumePercent(Number.NaN, 1000)).toBe(0);
  });

  it('ResumeBanner renders null when empty and displays pre-pair guidance vs Continue button states when paired', () => {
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

    const cannotResumeHtml = renderToString(React.createElement(ResumeBanner, {
      records: [sampleRecord],
      paired: true,
      canResume: false,
      busy: false,
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(cannotResumeHtml).toMatch(/<button type="button" disabled="">Tiếp tục tải<\/button>/);
    expect(cannotResumeHtml).toMatch(/<button type="button" class="secondary">Xóa<\/button>/);

    const busyHtml = renderToString(React.createElement(ResumeBanner, {
      records: [sampleRecord],
      paired: true,
      canResume: true,
      busy: true,
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(busyHtml).toMatch(/<button type="button" disabled="">Tiếp tục tải<\/button>/);
    expect(busyHtml).toMatch(/<button type="button" class="secondary" disabled="">Xóa<\/button>/);
  });

  it('ResumeBanner displays deduplicated remote resume hints and error banner across paired/unpaired states', () => {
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

    const unpairedErrorHtml = renderToString(React.createElement(ResumeBanner, {
      records: [],
      paired: false,
      canResume: false,
      busy: false,
      error: 'CHANNEL_CLOSED',
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(unpairedErrorHtml).toContain('role="alert"');
    expect(unpairedErrorHtml).toContain('data-error-code="CHANNEL_CLOSED"');
    expect(unpairedErrorHtml).toContain('tạm thời bị ngắt');
    expect(unpairedErrorHtml).not.toContain('Đã hiểu');

    const mixedHtml = renderToString(React.createElement(ResumeBanner, {
      records: [sampleRecord],
      remoteFiles: [
        { transferId: sampleRecord.manifest.transferId, name: 'video-du-lich.mp4', size: sampleRecord.manifest.size, durableOffset: sampleRecord.checkpoint.durableOffset },
        { transferId: 't2', name: 'remote-only.mp4', size: 1000, durableOffset: 500 }
      ],
      paired: true,
      canResume: true,
      busy: false,
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(mixedHtml).toContain('data-testid="resume-record"');
    expect(mixedHtml).toContain('data-testid="remote-resume-hint"');
    expect(mixedHtml).toContain('Máy kia đang có 1 file tải dở');
    expect(mixedHtml).toContain('remote-only.mp4');
    expect(mixedHtml).not.toContain('Chờ máy kia bấm Tiếp tục</p><p class="resume-banner-meta"><strong class="filename">video-du-lich.mp4');
    expect(mixedHtml).toContain('50% — Chờ máy kia bấm Tiếp tục');
  });

  it('ResumeSourcePrompt uses 1-tap file picker, distinct aria-labels, disabled states, and error rendering', () => {
    const html = renderToString(React.createElement(ResumeSourcePrompt, {
      record: sampleRecord,
      disabled: false,
      error: 'SOURCE_MISMATCH',
      wrongFileName: 'wrong.mp4',
      onSelectAndResume: async () => {},
      onReject: () => {}
    }));
    expect(html).toContain('data-testid="resume-source-request"');
    expect(html).toContain('aria-label="Yêu cầu chọn lại file nguồn"');
    expect(html).toContain('aria-label="Chọn lại file để gửi tiếp"');
    expect(html).toContain('video-du-lich.mp4');
    expect(html).toContain('45%');
    expect(html).toContain('55% còn lại');
    expect(html).not.toContain('Kiểm tra nguồn và tiếp tục');
    expect(html).toContain('Chọn lại file để gửi tiếp');
    expect(html).toContain('wrong.mp4');
    expect(html).toContain('Không tiếp tục');
    expect(html).toContain('role="alert"');

    const disabledNoErrorHtml = renderToString(React.createElement(ResumeSourcePrompt, {
      record: sampleRecord,
      disabled: true,
      error: '',
      onSelectAndResume: async () => {},
      onReject: () => {}
    }));
    expect(disabledNoErrorHtml).toMatch(/<input type="file" aria-label="Chọn lại file để gửi tiếp" disabled=""\/>/);
    expect(disabledNoErrorHtml).toMatch(/<button type="button" class="secondary">Không tiếp tục<\/button>/);
    expect(disabledNoErrorHtml).not.toContain('role="alert"');
  });
});
