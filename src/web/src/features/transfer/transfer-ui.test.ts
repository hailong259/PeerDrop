import React from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import { ConnectedPeerCard } from '../connection/ConnectedPeerCard';
import { DropZone } from './DropZone';

const renderEn = (element: React.ReactElement) =>
  renderToString(React.createElement(I18nProvider, { locale: 'en' }, element));

it('ConnectedPeerCard renders peer name, avatar, and correct status badge', () => {
  const html = renderEn(
    React.createElement(ConnectedPeerCard, {
      peerName: "Alice's Device",
      connectionState: 'connected',
      isOwner: true
    })
  );
  expect(html).toContain('Alice&#x27;s Device');
  expect(html).toContain('data-testid="peer-label"');
  expect(html).toContain('data-testid="connection-state"');
  expect(html).toContain('Ready');
});

it('ConnectedPeerCard renders transferring status, route badges, and retry button on failure', () => {
  const transferringHtml = renderEn(
    React.createElement(ConnectedPeerCard, {
      peerName: 'Alice',
      connectionState: 'connected',
      isTransferring: true,
      routeType: 'LAN'
    })
  );
  expect(transferringHtml).toContain('Transferring data');
  expect(transferringHtml).toContain('Same-network Wi-Fi');

  const p2pHtml = renderEn(
    React.createElement(ConnectedPeerCard, {
      connectionState: 'connected',
      routeType: 'P2P'
    })
  );
  expect(p2pHtml).toContain('Internet P2P');

  const turnHtml = renderEn(
    React.createElement(ConnectedPeerCard, {
      connectionState: 'connected',
      routeType: 'TURN'
    })
  );
  expect(turnHtml).toContain('Via TURN relay (max 300 MB)');

  const failedHtml = renderEn(
    React.createElement(ConnectedPeerCard, {
      connectionState: 'failed',
      isOwner: true,
      canOffer: true,
      isTransferring: true,
      onRetry: () => {}
    })
  );
  expect(failedHtml).toContain('Retry direct connection');
  expect(failedHtml).not.toContain('status-transferring');

  const guestFailedHtml = renderEn(
    React.createElement(ConnectedPeerCard, {
      connectionState: 'failed',
      isOwner: false,
      canOffer: true,
      onRetry: () => {}
    })
  );
  expect(guestFailedHtml).toContain('Retry direct connection');
});

it('ConnectedPeerCard renders reconnecting countdown when recovering and supports Vietnamese locale', () => {
  const html = renderEn(
    React.createElement(ConnectedPeerCard, {
      peerName: 'Bob',
      connectionState: 'recovering',
      reconnectCountdown: 45,
      isOwner: false
    })
  );
  expect(html).toContain('Bob');
  expect(html).toContain('Waiting to reconnect... (45s)');

  const viHtml = renderToString(
    React.createElement(
      I18nProvider,
      { locale: 'vi' },
      React.createElement(ConnectedPeerCard, {
        peerName: 'Bob',
        connectionState: 'recovering',
        reconnectCountdown: 45,
        isOwner: false
      })
    )
  );
  expect(viHtml).toContain('Đang chờ kết nối lại... (45s)');
});

it('ConnectedPeerCard renders "Close session" for owner and "Disconnect" for guest', () => {
  const ownerHtml = renderEn(
    React.createElement(ConnectedPeerCard, {
      connectionState: 'connected',
      isOwner: true,
      onDisconnect: () => {}
    })
  );
  expect(ownerHtml).toContain('Close session');
  expect(ownerHtml).toContain('aria-label="Close session"');
  expect(ownerHtml).not.toContain('Disconnect');

  const guestHtml = renderEn(
    React.createElement(ConnectedPeerCard, {
      connectionState: 'connected',
      isOwner: false,
      onDisconnect: () => {}
    })
  );
  expect(guestHtml).toContain('Disconnect');
  expect(guestHtml).toContain('aria-label="Disconnect from peer"');
  expect(guestHtml).not.toContain('Close session');
});

it('DropZone renders drop target and file selection input', () => {
  const html = renderEn(
    React.createElement(DropZone, {
      canOffer: true,
      onFilesSelected: () => {},
      pendingFiles: []
    })
  );
  expect(html).toContain('Choose files to send');
  expect(html).toContain('data-testid="send-batch"');
  expect(html).toContain('disabled');
});

it('DropZone keeps file input enabled when canSelect is true even if canOffer is false', () => {
  const html = renderEn(
    React.createElement(DropZone, {
      canOffer: false,
      canSelect: true,
      onFilesSelected: () => {},
      pendingFiles: []
    })
  );
  const inputMatch = html.match(/<input[^>]*type="file"[^>]*>/);
  expect(inputMatch?.[0]).not.toContain('disabled');
  const buttonMatch = html.match(/<button[^>]*data-testid="send-batch"[^>]*>/);
  expect(buttonMatch?.[0]).toContain('disabled');
});

it('DropZone renders compact staged view, clear/remove actions, and disables input when canSelect is false', () => {
  const f1 = new File(['abc'], 'photo.jpg', { type: 'image/jpeg' });
  const f2 = new File(['abcdef'], 'video.mp4', { type: 'video/mp4' });
  const stagedHtml = renderEn(
    React.createElement(DropZone, {
      canOffer: true,
      canSelect: true,
      onFilesSelected: () => {},
      pendingFiles: [f1, f2],
      onRemovePendingFile: () => {},
      onClearPendingFiles: () => {},
      onSendBatch: async () => {}
    })
  );
  expect(stagedHtml).toContain('dropzone-compact');
  expect(stagedHtml).toContain('2 files selected');
  expect(stagedHtml).toContain('photo.jpg');
  expect(stagedHtml).toContain('video.mp4');
  expect(stagedHtml).toContain('aria-label="Remove photo.jpg"');
  expect(stagedHtml).toContain('aria-label="Remove video.mp4"');
  expect(stagedHtml).toContain('Clear list');
  expect(stagedHtml).toContain('Send 2 files now');
  const sendMatch = stagedHtml.match(/<button[^>]*data-testid="send-batch"[^>]*>/);
  expect(sendMatch?.[0]).not.toContain('disabled');

  const disabledInputHtml = renderEn(
    React.createElement(DropZone, {
      canOffer: true,
      canSelect: false,
      onFilesSelected: () => {},
      pendingFiles: [f1]
    })
  );
  expect(disabledInputHtml).toContain('dropzone-disabled');
  const disabledInputMatch = disabledInputHtml.match(/<input[^>]*type="file"[^>]*>/);
  expect(disabledInputMatch?.[0]).toContain('disabled');

  const dup1 = new File(['abc'], 'photo.jpg', { type: 'image/jpeg' });
  const dup2 = new File(['abcdef'], 'photo.jpg', { type: 'image/jpeg' });
  const dupHtml = renderEn(
    React.createElement(DropZone, {
      canOffer: true,
      canSelect: true,
      onFilesSelected: () => {},
      pendingFiles: [dup1, dup2]
    })
  );
  expect(dupHtml).toContain('2 files selected');
  expect(dupHtml).toContain('<small>3 B</small>');
  expect(dupHtml).toContain('<small>6 B</small>');
});
