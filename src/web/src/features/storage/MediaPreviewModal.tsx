import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { getPreviewCategory } from './media-preview';

export const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024;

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
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const category = useMemo(
    () => getPreviewCategory(mimeType || file.type, fileName),
    [mimeType, file.type, fileName]
  );

  const [urlEntry, setUrlEntry] = useState<{ file: Blob | File; url: string } | null>(null);
  const [textEntry, setTextEntry] = useState<{ file: Blob | File; text: string } | null>(null);
  const [textErrorFile, setTextErrorFile] = useState<Blob | File | null>(null);

  const textTooLarge = category === 'text' && file.size > MAX_TEXT_PREVIEW_BYTES;
  const objectUrl = urlEntry?.file === file ? urlEntry.url : null;
  const textContent = textEntry?.file === file ? textEntry.text : null;
  const textReadFailed = textErrorFile === file;

  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }

    return () => {
      if (dialog?.open) {
        if (typeof dialog.close === 'function') {
          dialog.close();
        } else {
          dialog.removeAttribute('open');
        }
      }
      previousFocus?.focus?.();
    };
  }, []);

  useEffect(() => {
    if (category !== 'text' || textTooLarge) {
      return undefined;
    }

    let cancelled = false;
    void file
      .text()
      .then(text => {
        if (!cancelled) {
          setTextErrorFile(null);
          setTextEntry({ file, text });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTextEntry(null);
          setTextErrorFile(file);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [category, file, textTooLarge]);

  useEffect(() => {
    if (
      category !== 'image' &&
      category !== 'video' &&
      category !== 'audio' &&
      category !== 'pdf'
    ) {
      return undefined;
    }

    let active = true;
    const sourceBlob = category === 'pdf' ? new Blob([file], { type: 'application/pdf' }) : file;
    const createdUrl = URL.createObjectURL(sourceBlob);
    queueMicrotask(() => {
      if (active) setUrlEntry({ file, url: createdUrl });
    });
    return () => {
      active = false;
      URL.revokeObjectURL(createdUrl);
    };
  }, [category, file]);

  return (
    // Keyboard dismissal uses Escape (onCancel) and the close button; onClick closes on backdrop click.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="media-preview-dialog"
      data-testid="media-preview-dialog"
      onCancel={e => {
        e.preventDefault();
        onClose();
      }}
      onClick={e => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="media-preview-content">
        <header className="media-preview-header">
          <span id={titleId} className="media-preview-title" title={fileName}>
            {fileName}
          </span>
          <button type="button" className="secondary media-preview-close" onClick={onClose}>
            {t.mediaPreview.closeButton}
          </button>
        </header>

        <div className="media-preview-body">
          {category === 'image' && objectUrl && (
            <img src={objectUrl} alt={fileName} className="media-preview-image" />
          )}

          {category === 'video' && objectUrl && (
            <video controls autoPlay src={objectUrl} className="media-preview-video">
              <track kind="captions" />
            </video>
          )}

          {category === 'audio' && objectUrl && (
            <audio controls autoPlay src={objectUrl} className="media-preview-audio">
              <track kind="captions" />
            </audio>
          )}

          {category === 'pdf' && objectUrl && (
            <div className="media-preview-pdf-wrap">
              <iframe
                src={objectUrl}
                title={fileName}
                className="media-preview-frame"
                data-testid="media-preview-frame"
              />
              <a href={objectUrl} download={fileName} className="secondary media-preview-download">
                {t.mediaPreview.downloadFallback}
              </a>
            </div>
          )}

          {category === 'text' && textTooLarge && (
            <p className="media-preview-unsupported" data-testid="media-preview-too-large">
              {t.mediaPreview.tooLarge}
            </p>
          )}

          {category === 'text' && !textTooLarge && textReadFailed && (
            <p
              className="media-preview-unsupported"
              role="alert"
              data-testid="media-preview-read-error"
            >
              {t.mediaPreview.readFailed}
            </p>
          )}

          {category === 'text' && !textTooLarge && !textReadFailed && textContent !== null && (
            <pre className="media-preview-text" data-testid="media-preview-text">
              {textContent}
            </pre>
          )}

          {!category && <p className="media-preview-unsupported">{t.mediaPreview.unsupported}</p>}
        </div>
      </div>
    </dialog>
  );
}
