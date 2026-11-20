import { useEffect, useMemo, useRef } from 'react';
import { getPreviewCategory } from './media-preview';

export interface MediaPreviewModalProps {
  file: Blob | File;
  fileName: string;
  mimeType?: string;
  onClose: () => void;
}

export function MediaPreviewModal({ file, fileName, mimeType = '', onClose }: MediaPreviewModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const category = useMemo(() => getPreviewCategory(mimeType || file.type, fileName), [mimeType, file.type, fileName]);
  const url = useMemo(() => URL.createObjectURL(file), [file]);

  useEffect(() => {
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [url]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      open
      className="media-preview-dialog"
      data-testid="media-preview-dialog"
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        width: '100vw',
        height: '100vh',
        maxWidth: '100vw',
        maxHeight: '100vh',
        margin: 0,
        padding: 0,
        border: 'none',
        background: 'rgba(0, 0, 0, 0.75)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      <div
        className="media-preview-content"
        style={{
          background: 'var(--bg-surface, #1e293b)',
          color: 'var(--text-primary, #f8fafc)',
          borderRadius: '16px',
          maxWidth: '90vw',
          maxHeight: '90vh',
          width: '640px',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
          overflow: 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.1)'
          }}
        >
          <span
            style={{
              fontWeight: 600,
              fontSize: '14px',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              maxWidth: '80%'
            }}
            title={fileName}
          >
            {fileName}
          </span>
          <button
            type="button"
            className="secondary"
            onClick={onClose}
            style={{
              padding: '4px 12px',
              fontSize: '14px',
              cursor: 'pointer'
            }}
          >
            ✕ Đóng
          </button>
        </header>

        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            overflow: 'auto',
            background: 'rgba(0, 0, 0, 0.2)'
          }}
        >
          {category === 'image' && (
            <img
              src={url}
              alt={fileName}
              style={{
                maxWidth: '100%',
                maxHeight: '70vh',
                objectFit: 'contain',
                borderRadius: '8px'
              }}
            />
          )}

          {category === 'video' && (
            <video
              controls
              autoPlay
              src={url}
              style={{
                maxWidth: '100%',
                maxHeight: '70vh',
                borderRadius: '8px'
              }}
            />
          )}

          {category === 'audio' && (
            <audio
              controls
              autoPlay
              src={url}
              style={{
                width: '100%',
                marginTop: '16px',
                marginBottom: '16px'
              }}
            />
          )}

          {(category === 'pdf' || category === 'text') && (
            <iframe
              src={url}
              title={fileName}
              sandbox="allow-scripts allow-same-origin"
              style={{
                width: '100%',
                height: '70vh',
                border: 'none',
                borderRadius: '8px',
                background: '#ffffff'
              }}
            />
          )}

          {!category && (
            <p style={{ color: '#94a3b8', fontSize: '14px' }}>
              Định dạng file này không hỗ trợ xem trước trực tiếp.
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}
