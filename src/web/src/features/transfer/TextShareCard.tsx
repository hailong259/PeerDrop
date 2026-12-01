import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { copyToClipboard } from '../../shared/clipboard';

export { copyToClipboard };

export interface TextShareCardProps {
  onSend: (text: string) => Promise<void>;
  lastReceivedText: string | null;
  ready: boolean;
  mode?: 'tab' | 'toast';
}

export const TextShareCard: React.FC<TextShareCardProps> = ({
  onSend,
  lastReceivedText,
  ready,
  mode = 'tab'
}) => {
  const { locale, t, format } = useI18n();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedForText, setCopiedForText] = useState<string | null>(null);
  const [dismissedForText, setDismissedForText] = useState<string | null>(null);
  const sendLockRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const copied = copiedForText !== null && copiedForText === lastReceivedText;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleSend = useCallback(async () => {
    if (!text.trim() || sending || sendLockRef.current || !ready) return;
    sendLockRef.current = true;
    setSending(true);
    setError(null);
    try {
      await onSend(text);
      setText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t.textShare.sendFailedFallback);
    } finally {
      sendLockRef.current = false;
      setSending(false);
    }
  }, [text, sending, ready, onSend, t.textShare.sendFailedFallback]);

  const handleCopy = useCallback(async () => {
    if (!lastReceivedText) return;
    const copiedValue = lastReceivedText;
    const success = await copyToClipboard(copiedValue);
    if (success) {
      setCopiedForText(copiedValue);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedForText(prev => (prev === copiedValue ? null : prev));
      }, 2000);
    }
  }, [lastReceivedText]);

  if (mode === 'toast') {
    if (lastReceivedText === null || dismissedForText === lastReceivedText) return null;
    return (
      <div className="text-toast-bar" data-testid="received-text-container">
        <div className="text-toast-content">
          <span className="text-toast-badge">{t.textShare.newBadge}</span>
          <span className="text-share-content">{lastReceivedText}</span>
        </div>
        <div className="text-toast-actions">
          <button
            type="button"
            className="secondary copy-btn"
            onClick={() => void handleCopy()}
            data-testid="copy-received-text-btn"
          >
            {copied ? t.textShare.copied : t.textShare.copy}
          </button>
          <button
            type="button"
            className="secondary toast-dismiss-btn"
            aria-label={t.textShare.dismissToastAria}
            data-testid="dismiss-toast-btn"
            onClick={() => setDismissedForText(lastReceivedText)}
          >
            ✕
          </button>
        </div>
      </div>
    );
  }

  const numberLocale = locale === 'vi' ? 'vi-VN' : 'en-US';

  return (
    <div className="card text-share-card">
      <div className="text-share-header">
        <h3 className="text-share-title">{t.textShare.title}</h3>
        <span className="text-share-count">
          {format(t.textShare.charCount, {
            count: text.length.toLocaleString(numberLocale)
          })}
        </span>
      </div>

      <textarea
        className="text-share-input"
        aria-label={t.textShare.inputAria}
        placeholder={t.textShare.placeholder}
        rows={3}
        value={text}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            void handleSend();
          }
        }}
        disabled={!ready || sending}
      />

      <div className="text-share-actions">
        <span className="text-share-shortcut">{t.textShare.shortcutHint}</span>
        {error && (
          <span role="alert" className="text-share-error">
            {error}
          </span>
        )}
        <button
          type="button"
          data-testid="send-text-btn"
          aria-label={t.textShare.sendAria}
          className="btn btn-primary text-share-btn"
          onClick={() => void handleSend()}
          disabled={!ready || !text.trim() || sending}
        >
          {sending ? t.textShare.sending : t.textShare.sendButton}
        </button>
      </div>

      {lastReceivedText !== null && (
        <div className="text-share-received" data-testid="received-text-container">
          <div className="text-share-received-header">
            <span className="text-share-received-label">{t.textShare.receivedLabel}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm copy-btn"
              onClick={() => void handleCopy()}
              data-testid="copy-received-text-btn"
            >
              {copied ? t.textShare.copied : t.textShare.copyWithIcon}
            </button>
          </div>
          <pre className="text-share-content">{lastReceivedText}</pre>
        </div>
      )}
    </div>
  );
};
