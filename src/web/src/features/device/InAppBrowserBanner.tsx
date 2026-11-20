import React, { useState } from 'react';
import { isCurrentInAppBrowser } from './in-app-browser';

export const InAppBrowserBanner: React.FC = () => {
  const [dismissed, setDismissed] = useState(false);
  const inApp = isCurrentInAppBrowser();

  if (!inApp || dismissed) return null;

  return (
    <div
      className="notice in-app-browser-banner"
      data-testid="in-app-browser-banner"
      style={{
        background: 'var(--pd-warning-bg, #fef3c7)',
        borderColor: 'var(--pd-warning-border, #f59e0b)',
        color: 'var(--pd-warning-text, #92400e)',
        marginBottom: '1rem',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '0.75rem',
        padding: '0.85rem 1rem',
        borderRadius: '0.75rem',
        borderWidth: '1px',
        borderStyle: 'solid'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <span style={{ fontSize: '1.25rem' }}>⚠️</span>
        <span style={{ fontSize: '0.9rem', lineHeight: '1.4' }}>
          Bạn đang mở PeerDrop trong ứng dụng mạng xã hội (Zalo, Facebook...). WebRTC và lưu trữ tệp có thể bị hạn chế.
          Vui lòng bấm <strong>•••</strong> ở góc trên và chọn <strong>Mở bằng trình duyệt</strong> (Chrome/Safari).
        </span>
      </div>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="Đóng cảnh báo"
        style={{
          background: 'transparent',
          border: 'none',
          color: 'inherit',
          cursor: 'pointer',
          fontSize: '1.2rem',
          padding: '0.2rem 0.5rem',
          minHeight: 'auto',
          lineHeight: '1'
        }}
      >
        ✕
      </button>
    </div>
  );
};
