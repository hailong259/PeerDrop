import React from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import { TextShareCard, copyToClipboard } from './TextShareCard';

const renderEn = (element: React.ReactElement) =>
  renderToString(React.createElement(I18nProvider, { locale: 'en' }, element));

describe('TextShareCard clipboard helper and render modes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('copyToClipboard_uses_navigator_clipboard_when_available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const result = await copyToClipboard('test copy');
    expect(result).toBe(true);
    expect(writeText).toHaveBeenCalledWith('test copy');
  });

  it('renders full compose card in default tab mode with accessible controls', () => {
    const html = renderEn(
      React.createElement(TextShareCard, {
        onSend: async () => {},
        lastReceivedText: 'Hello PeerDrop',
        ready: true
      })
    );
    expect(html).toContain('text-share-card');
    expect(html).toContain('0 chars');
    expect(html).toContain('aria-label="Message text to send"');
    expect(html).toContain('data-testid="send-text-btn"');
    expect(html).toContain('aria-label="Send text"');
    expect(html).toContain('data-testid="received-text-container"');
    expect(html).toContain('data-testid="copy-received-text-btn"');
    expect(html).toContain('Hello PeerDrop');

    const viHtml = renderToString(
      React.createElement(
        I18nProvider,
        { locale: 'vi' },
        React.createElement(TextShareCard, {
          onSend: async () => {},
          lastReceivedText: 'Xin chào',
          ready: true
        })
      )
    );
    expect(viHtml).toContain('0 ký tự');
    expect(viHtml).toContain('aria-label="Gửi văn bản"');
  });

  it('renders compact toast bar only when lastReceivedText is non-null in toast mode', () => {
    const emptyToastHtml = renderEn(
      React.createElement(TextShareCard, {
        mode: 'toast',
        onSend: async () => {},
        lastReceivedText: null,
        ready: true
      })
    );
    expect(emptyToastHtml).toBe('');

    const toastHtml = renderEn(
      React.createElement(TextShareCard, {
        mode: 'toast',
        onSend: async () => {},
        lastReceivedText: 'OTP: 654321',
        ready: true
      })
    );
    expect(toastHtml).toContain('text-toast-bar');
    expect(toastHtml).toContain('New message');
    expect(toastHtml).toContain('OTP: 654321');
    expect(toastHtml).toContain('data-testid="received-text-container"');
    expect(toastHtml).toContain('data-testid="copy-received-text-btn"');
    expect(toastHtml).toContain('data-testid="dismiss-toast-btn"');
    expect(toastHtml).toContain('Copy');
    expect(toastHtml).not.toContain('send-text-btn');
    expect(toastHtml).not.toContain('<textarea');
  });
});
