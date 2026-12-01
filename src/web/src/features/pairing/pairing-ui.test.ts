import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import { PairingPanel } from './PairingPanel';
import type { SessionClient } from './session-client';
import type { SignalingClient } from './signalr-client';

const mockApi = {} as SessionClient;
const mockSignaling = {
  on: () => () => {},
  canSignal: true
} as unknown as SignalingClient;

const renderEn = (element: React.ReactElement) =>
  renderToString(React.createElement(I18nProvider, { locale: 'en' }, element));

describe('PairingPanel UI', () => {
  it('PairingPanel renders English default and Vietnamese when configured', () => {
    const html = renderEn(
      React.createElement(PairingPanel, {
        api: mockApi,
        signaling: mockSignaling
      })
    );
    expect(html).toContain('Ready to pair');
    expect(html).toContain('Create Session');
    expect(html).not.toContain('Hai thiết bị đã ghép đôi.');

    const viHtml = renderToString(
      React.createElement(
        I18nProvider,
        { locale: 'vi' },
        React.createElement(PairingPanel, {
          api: mockApi,
          signaling: mockSignaling
        })
      )
    );
    expect(viHtml).toContain('Sẵn sàng ghép đôi');
    expect(viHtml).toContain('Tạo phiên');
  });

  it('PairingPanel checks Quick pair (Auto-approve) by default', () => {
    const html = renderEn(
      React.createElement(PairingPanel, {
        api: mockApi,
        signaling: mockSignaling
      })
    );
    expect(html).toContain('data-enabled="true"');
    expect(html).toContain('Quick pair');
    expect(html).toContain('Auto-approve');
    expect(html).toMatch(/<input[^>]*class="quick-pair-checkbox"[^>]*checked=""/);

    const viHtml = renderToString(
      React.createElement(
        I18nProvider,
        { locale: 'vi' },
        React.createElement(PairingPanel, {
          api: mockApi,
          signaling: mockSignaling
        })
      )
    );
    expect(viHtml).toContain('Ghép đôi nhanh');
    expect(viHtml).toContain('Tự động duyệt');
  });

  it('PairingPanel syncs controlled deviceLabel prop into rendered device input', () => {
    const html = renderEn(
      React.createElement(PairingPanel, {
        api: mockApi,
        signaling: mockSignaling,
        deviceLabel: 'Synced Studio Mac'
      })
    );
    expect(html).toContain('value="Synced Studio Mac"');
  });

  it('PairingPanel source does not contain redundant notice banner or standalone close button', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './PairingPanel.tsx'), 'utf-8');
    expect(source).not.toContain('Hai thiết bị đã ghép đôi.');
    expect(source).not.toContain('close-session-btn');
  });

  it('PairedSummary conditionally applies status-line-hidden when phase is paired', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './PairedSummary.tsx'), 'utf-8');
    expect(source).toContain("status-line${phase === 'paired' ? ' status-line-hidden' : ''}");
  });

  it('styles/app.css defines .status-line.status-line-hidden', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../../styles/app.css'), 'utf-8');
    expect(css).toContain('.status-line.status-line-hidden');
    expect(css).toMatch(/clip:\s*rect\(0,\s*0,\s*0,\s*0\)/);
  });

  it('PairingPanel accepts onRequestCloseRef prop without error', () => {
    const closeRef = { current: null };
    const html = renderEn(
      React.createElement(PairingPanel, {
        api: mockApi,
        signaling: mockSignaling,
        onRequestCloseRef: closeRef
      })
    );
    expect(html).toContain('pairing');
  });

  it('onRequestCloseRef contract binds close and guards api.close by ownerId', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './usePairingState.ts'), 'utf-8');
    expect(source).toContain('onRequestCloseRef.current = close');
    expect(source).toContain('onRequestCloseRef.current = null');
    expect(source).toContain('if (current.ownerId === actorRef.current)');
    expect(source).toContain('await run(() => api.close(current.sessionId))');
  });
});
