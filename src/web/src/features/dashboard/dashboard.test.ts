import { it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';
import { ConnectedPeerCard } from './ConnectedPeerCard';
import { DropZone } from './DropZone';
import { TransferFeed } from './TransferFeed';

it('ConnectedPeerCard renders peer name, avatar, and correct status badge', () => {
  const html = renderToString(React.createElement(ConnectedPeerCard, {
    peerName: 'Máy của Alice',
    connectionState: 'connected',
    isOwner: true,
  }));
  expect(html).toContain('Máy của Alice');
  expect(html).toContain('data-testid="peer-label"');
  expect(html).toContain('data-testid="connection-state"');
  expect(html).toContain('Sẵn sàng');
});

it('ConnectedPeerCard renders transferring status, simplified route badges, and retry button on failure', () => {
  const transferringHtml = renderToString(React.createElement(ConnectedPeerCard, {
    peerName: 'Máy của Alice',
    connectionState: 'connected',
    isTransferring: true,
    routeType: 'LAN',
  }));
  expect(transferringHtml).toContain('Đang truyền dữ liệu');
  expect(transferringHtml).toContain('Wi-Fi cùng mạng');

  const p2pHtml = renderToString(React.createElement(ConnectedPeerCard, {
    connectionState: 'connected',
    routeType: 'P2P',
  }));
  expect(p2pHtml).toContain('Internet P2P');

  const turnHtml = renderToString(React.createElement(ConnectedPeerCard, {
    connectionState: 'connected',
    routeType: 'TURN',
  }));
  expect(turnHtml).toContain('Qua máy chủ trung gian (tối đa 300 MB)');

  const failedHtml = renderToString(React.createElement(ConnectedPeerCard, {
    connectionState: 'failed',
    isOwner: true,
    canOffer: true,
    isTransferring: true,
    onRetry: () => {},
  }));
  expect(failedHtml).toContain('Thử lại kết nối trực tiếp');
  expect(failedHtml).not.toContain('status-transferring');

  const guestFailedHtml = renderToString(React.createElement(ConnectedPeerCard, {
    connectionState: 'failed',
    isOwner: false,
    canOffer: true,
    onRetry: () => {},
  }));
  expect(guestFailedHtml).toContain('Thử lại kết nối trực tiếp');
});

it('ConnectedPeerCard renders reconnecting countdown when recovering', () => {
  const html = renderToString(React.createElement(ConnectedPeerCard, {
    peerName: 'Máy của Bob',
    connectionState: 'recovering',
    reconnectCountdown: 45,
    isOwner: false,
  }));
  expect(html).toContain('Máy của Bob');
  expect(html).toContain('Đang chờ kết nối lại... (45s)');
});

it('ConnectedPeerCard renders "Đóng phiên" button when isOwner is true', () => {
  const html = renderToString(React.createElement(ConnectedPeerCard, {
    connectionState: 'connected',
    isOwner: true,
    onDisconnect: () => {},
  }));
  expect(html).toContain('Đóng phiên');
  expect(html).toContain('aria-label="Đóng phiên"');
  expect(html).not.toContain('Ngắt kết nối');
});

it('ConnectedPeerCard renders "Ngắt kết nối" button when isOwner is false', () => {
  const html = renderToString(React.createElement(ConnectedPeerCard, {
    connectionState: 'connected',
    isOwner: false,
    onDisconnect: () => {},
  }));
  expect(html).toContain('Ngắt kết nối');
  expect(html).toContain('aria-label="Ngắt kết nối với thiết bị"');
  expect(html).not.toContain('Đóng phiên');
});

it('DropZone renders drop target and file selection input', () => {
  const html = renderToString(React.createElement(DropZone, {
    canOffer: true,
    onFilesSelected: () => {},
    pendingFiles: [],
  }));
  expect(html).toContain('Chọn file gửi');
  expect(html).toContain('data-testid="send-batch"');
  expect(html).toContain('disabled');
});

it('DropZone keeps file input enabled when canSelect is true even if canOffer is false', () => {
  const html = renderToString(React.createElement(DropZone, {
    canOffer: false,
    canSelect: true,
    onFilesSelected: () => {},
    pendingFiles: [],
  }));
  expect(html).toMatch(/<input[^>]*type="file"[^>]*>/);
  const inputMatch = html.match(/<input[^>]*type="file"[^>]*>/);
  expect(inputMatch?.[0]).not.toContain('disabled');
  const buttonMatch = html.match(/<button[^>]*data-testid="send-batch"[^>]*>/);
  expect(buttonMatch?.[0]).toContain('disabled');
});

it('DropZone renders compact staged view, clear/remove actions, and disables input when canSelect is false', () => {
  const f1 = new File(['abc'], 'photo.jpg', { type: 'image/jpeg' });
  const f2 = new File(['abcdef'], 'video.mp4', { type: 'video/mp4' });
  const stagedHtml = renderToString(React.createElement(DropZone, {
    canOffer: true,
    canSelect: true,
    onFilesSelected: () => {},
    pendingFiles: [f1, f2],
    onRemovePendingFile: () => {},
    onClearPendingFiles: () => {},
    onSendBatch: async () => {},
  }));
  expect(stagedHtml).toContain('dropzone-compact');
  expect(stagedHtml).toContain('Đã chọn 2 file');
  expect(stagedHtml).toContain('photo.jpg');
  expect(stagedHtml).toContain('video.mp4');
  expect(stagedHtml).toContain('aria-label="Xóa photo.jpg"');
  expect(stagedHtml).toContain('aria-label="Xóa video.mp4"');
  expect(stagedHtml).toContain('Xóa danh sách');
  expect(stagedHtml).toContain('Gửi 2 file ngay');
  const sendMatch = stagedHtml.match(/<button[^>]*data-testid="send-batch"[^>]*>/);
  expect(sendMatch?.[0]).not.toContain('disabled');

  const disabledInputHtml = renderToString(React.createElement(DropZone, {
    canOffer: true,
    canSelect: false,
    onFilesSelected: () => {},
    pendingFiles: [f1],
  }));
  expect(disabledInputHtml).toContain('dropzone-disabled');
  const disabledInputMatch = disabledInputHtml.match(/<input[^>]*type="file"[^>]*>/);
  expect(disabledInputMatch?.[0]).toContain('disabled');

  const dup1 = new File(['abc'], 'photo.jpg', { type: 'image/jpeg' });
  const dup2 = new File(['abcdef'], 'photo.jpg', { type: 'image/jpeg' });
  const dupHtml = renderToString(React.createElement(DropZone, {
    canOffer: true,
    canSelect: true,
    onFilesSelected: () => {},
    pendingFiles: [dup1, dup2],
  }));
  expect(dupHtml).toContain('Đã chọn 2 file');
  expect(dupHtml).toContain('<small>3 B</small>');
  expect(dupHtml).toContain('<small>6 B</small>');
});

it('TransferFeed renders batch progress and entries', () => {
  const html = renderToString(React.createElement(TransferFeed, {
    snapshot: {
      batchId: 'batch-1',
      stage: 'transferring',
      direction: 'send',
      folderName: '',
      currentIndex: 0,
      entries: [
        { transferId: 't1', name: 'photo.jpg', size: 1024, stage: 'transferring' },
        { transferId: 't2', name: 'doc.pdf', size: 2048, stage: 'queued' },
      ],
    },
    progress: null,
    direction: 'send',
    fileActive: true,
  }));
  expect(html).toContain('data-testid="batch-progress"');
  expect(html).toContain('data-testid="batch-stage"');
  expect(html).toContain('photo.jpg');
});
