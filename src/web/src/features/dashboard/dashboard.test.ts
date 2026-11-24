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
  expect(html).toContain('Đã kết nối');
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
