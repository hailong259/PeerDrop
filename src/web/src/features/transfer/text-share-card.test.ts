import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';
import { TextShareCard, copyToClipboard } from './TextShareCard';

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
    const html = renderToString(React.createElement(TextShareCard, {
      onSend: async () => {},
      lastReceivedText: 'Xin chào',
      ready: true,
    }));
    expect(html).toContain('text-share-card');
    expect(html).toContain('0 ký tự');
    expect(html).toContain('aria-label="Nội dung tin nhắn cần gửi"');
    expect(html).toContain('data-testid="send-text-btn"');
    expect(html).toContain('aria-label="Gửi văn bản"');
    expect(html).toContain('data-testid="received-text-container"');
    expect(html).toContain('data-testid="copy-received-text-btn"');
    expect(html).toContain('Xin chào');
  });

  it('renders compact toast bar only when lastReceivedText is non-null in toast mode', () => {
    const emptyToastHtml = renderToString(React.createElement(TextShareCard, {
      mode: 'toast',
      onSend: async () => {},
      lastReceivedText: null,
      ready: true,
    }));
    expect(emptyToastHtml).toBe('');

    const toastHtml = renderToString(React.createElement(TextShareCard, {
      mode: 'toast',
      onSend: async () => {},
      lastReceivedText: 'OTP: 654321',
      ready: true,
    }));
    expect(toastHtml).toContain('text-toast-bar');
    expect(toastHtml).toContain('Tin mới');
    expect(toastHtml).toContain('OTP: 654321');
    expect(toastHtml).toContain('data-testid="received-text-container"');
    expect(toastHtml).toContain('data-testid="copy-received-text-btn"');
    expect(toastHtml).toContain('Sao chép');
    expect(toastHtml).not.toContain('send-text-btn');
    expect(toastHtml).not.toContain('<textarea');
  });
});
