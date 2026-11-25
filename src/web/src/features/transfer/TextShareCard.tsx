import React, { useState, useCallback, useEffect, useRef } from 'react';

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      if ('vibrate' in navigator && typeof navigator.vibrate === 'function') {
        navigator.vibrate(120);
      }
      return true;
    }
  } catch {
    // clipboard write failed
  }
  return false;
}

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
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const sendLockRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCopied(false);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [lastReceivedText]);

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
      setError(err instanceof Error ? err.message : 'Gửi văn bản thất bại');
    } finally {
      sendLockRef.current = false;
      setSending(false);
    }
  }, [text, sending, ready, onSend]);

  const handleCopy = useCallback(async () => {
    if (!lastReceivedText) return;
    const success = await copyToClipboard(lastReceivedText);
    if (success) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 2000);
    }
  }, [lastReceivedText]);

  if (mode === 'toast') {
    if (lastReceivedText === null) return null;
    return (
      <div className="text-toast-bar" data-testid="received-text-container">
        <div className="text-toast-content">
          <span className="text-toast-badge">Tin mới</span>
          <span className="text-share-content">{lastReceivedText}</span>
        </div>
        <button
          type="button"
          className="secondary copy-btn"
          onClick={handleCopy}
          data-testid="copy-received-text-btn"
        >
          {copied ? 'Đã chép! ✓' : 'Sao chép'}
        </button>
      </div>
    );
  }

  return (
    <div className="card text-share-card">
      <div className="text-share-header">
        <h3 className="text-share-title">⚡ Chia sẻ văn bản & Clipboard</h3>
        <span className="text-share-count">{`${text.length.toLocaleString('vi-VN')} ký tự`}</span>
      </div>

      <textarea
        className="text-share-input"
        aria-label="Nội dung tin nhắn cần gửi"
        placeholder="Nhập hoặc dán văn bản / liên kết cần gửi trực tiếp..."
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        disabled={!ready || sending}
      />

      <div className="text-share-actions">
        {error && <span role="alert" className="text-share-error">{error}</span>}
        <button
          type="button"
          data-testid="send-text-btn"
          aria-label="Gửi văn bản"
          className="btn btn-primary text-share-btn"
          onClick={handleSend}
          disabled={!ready || !text.trim() || sending}
        >
          {sending ? 'Đang gửi...' : '⚡ Bắn văn bản'}
        </button>
      </div>

      {lastReceivedText !== null && (
        <div className="text-share-received" data-testid="received-text-container">
          <div className="text-share-received-header">
            <span className="text-share-received-label">Văn bản vừa nhận:</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm copy-btn"
              onClick={handleCopy}
              data-testid="copy-received-text-btn"
            >
              {copied ? 'Đã chép! ✓' : 'Sao chép 📋'}
            </button>
          </div>
          <pre className="text-share-content">{lastReceivedText}</pre>
        </div>
      )}
    </div>
  );
};
