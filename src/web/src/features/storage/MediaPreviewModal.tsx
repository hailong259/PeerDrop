import { useEffect, useMemo, useRef } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { getPreviewCategory } from './media-preview';

export interface MediaPreviewModalProps {
  file: Blob | File;
  fileName: string;
  mimeType?: string;
  onClose: () => void;
}

export function MediaPreviewModal({
  file,
  fileName,
  mimeType = '',
  onClose
}: MediaPreviewModalProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const category = useMemo(
    () => getPreviewCategory(mimeType || file.type, fileName),
    [mimeType, file.type, fileName]
  );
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
      onClick={e => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="media-preview-content" onClick={e => e.stopPropagation()}>
        <header className="media-preview-header">
          <span className="media-preview-title" title={fileName}>
            {fileName}
          </span>
          <button type="button" className="secondary media-preview-close" onClick={onClose}>
            {t.mediaPreview.closeButton}
          </button>
        </header>

        <div className="media-preview-body">
          {category === 'image' && <img src={url} alt={fileName} className="media-preview-image" />}

          {category === 'video' && (
            <video controls autoPlay src={url} className="media-preview-video" />
          )}

          {category === 'audio' && (
            <audio controls autoPlay src={url} className="media-preview-audio" />
          )}

          {(category === 'pdf' || category === 'text') && (
            <iframe
              src={url}
              title={fileName}
              sandbox="allow-scripts allow-same-origin"
              className="media-preview-frame"
            />
          )}

          {!category && <p className="media-preview-unsupported">{t.mediaPreview.unsupported}</p>}
        </div>
      </div>
    </dialog>
  );
}
