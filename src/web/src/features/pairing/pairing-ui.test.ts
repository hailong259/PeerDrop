import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { PairingPanel } from './PairingPanel';
import type { SessionClient } from './session-client';
import type { SignalingClient } from './signalr-client';

const mockApi = {} as SessionClient;
const mockSignaling = {
  on: () => () => {},
  canSignal: true,
} as unknown as SignalingClient;

describe('PairingPanel UI', () => {
  it('PairingPanel does not render redundant notice banner', () => {
    const html = renderToString(React.createElement(PairingPanel, {
      api: mockApi,
      signaling: mockSignaling,
    }));
    expect(html).not.toContain('Hai thiết bị đã ghép đôi.');
  });

  it('PairingPanel source does not contain redundant notice banner or standalone close button', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './PairingPanel.tsx'), 'utf-8');
    expect(source).not.toContain('Hai thiết bị đã ghép đôi.');
    expect(source).not.toContain('close-session-btn');
  });

  it('PairingPanel source conditionally applies status-line-hidden when phase is paired', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './PairingPanel.tsx'), 'utf-8');
    expect(source).toContain("status-line${phase === 'paired' ? ' status-line-hidden' : ''}");
  });

  it('app.css defines .status-line.status-line-hidden', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../../app.css'), 'utf-8');
    expect(css).toContain('.status-line.status-line-hidden');
    expect(css).toContain('clip:rect(0,0,0,0)');
  });

  it('PairingPanel accepts onRequestCloseRef prop without error', () => {
    const closeRef = { current: null };
    const html = renderToString(React.createElement(PairingPanel, {
      api: mockApi,
      signaling: mockSignaling,
      onRequestCloseRef: closeRef,
    }));
    expect(html).toContain('pairing');
  });

  it('onRequestCloseRef contract binds close and guards api.close by ownerId', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './PairingPanel.tsx'), 'utf-8');
    expect(source).toContain('onRequestCloseRef.current = close');
    expect(source).toContain('onRequestCloseRef.current = null');
    expect(source).toContain('if (current.ownerId === actorRef.current)');
    expect(source).toContain('await run(()=>api.close(current.sessionId))');
  });
});
