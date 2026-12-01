import { StrictMode, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import { MAX_TEXT_PREVIEW_BYTES, MediaPreviewModal } from './MediaPreviewModal';

describe('MediaPreviewModal (DOM)', () => {
  let seq = 0;
  let activeUrls: Set<string>;
  let createdBlobs: Blob[];
  let showModalSpy: ReturnType<typeof vi.fn>;
  let closeSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    seq = 0;
    activeUrls = new Set();
    createdBlobs = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) createdBlobs.push(blob);
      const url = `blob:mock-${++seq}`;
      activeUrls.add(url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      activeUrls.delete(url);
    });

    showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    closeSpy = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    });
    HTMLDialogElement.prototype.showModal = showModalSpy as unknown as () => void;
    HTMLDialogElement.prototype.close = closeSpy as unknown as () => void;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps an active non-revoked blob URL for images under React StrictMode', async () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'pic.png', { type: 'image/png' });
    render(
      <StrictMode>
        <I18nProvider locale="en">
          <MediaPreviewModal file={file} fileName="pic.png" onClose={() => {}} />
        </I18nProvider>
      </StrictMode>
    );

    const img = await screen.findByRole('img', { name: 'pic.png' });
    const src = img.getAttribute('src');
    expect(src).toBeTruthy();
    expect(activeUrls.has(src!)).toBe(true);
    expect(showModalSpy).toHaveBeenCalled();
  });

  it('closes on dialog cancel event (Escape) and restores focus to the opener button', () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <I18nProvider locale="en">
          <button type="button" onClick={() => setOpen(true)}>
            Open preview
          </button>
          {open && (
            <MediaPreviewModal
              file={new File(['hello'], 'note.txt', { type: 'text/plain' })}
              fileName="note.txt"
              onClose={() => setOpen(false)}
            />
          )}
        </I18nProvider>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open preview' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const dialog = screen.getByTestId('media-preview-dialog');
    expect(dialog).toBeInTheDocument();

    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.queryByTestId('media-preview-dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it('renders text files in a safe <pre> and rejects files over 1 MB', async () => {
    const evilFile = new File(['<script>alert(1)</script>'], 'evil.txt', { type: 'text/plain' });
    const { rerender } = render(
      <I18nProvider locale="en">
        <MediaPreviewModal file={evilFile} fileName="evil.txt" onClose={() => {}} />
      </I18nProvider>
    );

    const pre = await screen.findByTestId('media-preview-text');
    expect(pre.tagName).toBe('PRE');
    expect(pre.textContent).toBe('<script>alert(1)</script>');
    expect(document.querySelector('iframe')).toBeNull();
    expect(document.querySelector('script')).toBeNull();

    const oversized = new Blob([new Uint8Array(MAX_TEXT_PREVIEW_BYTES + 1)], {
      type: 'text/plain'
    });
    rerender(
      <I18nProvider locale="en">
        <MediaPreviewModal file={oversized} fileName="huge.txt" onClose={() => {}} />
      </I18nProvider>
    );
    await waitFor(() => expect(screen.getByTestId('media-preview-too-large')).toBeVisible());
  });

  it('re-creates PDF blob with fixed application/pdf type and renders unsandboxed iframe', async () => {
    const raw = new File(['%PDF-1.4'], 'report.pdf', { type: 'application/octet-stream' });
    render(
      <I18nProvider locale="en">
        <MediaPreviewModal
          file={raw}
          fileName="report.pdf"
          mimeType="application/pdf"
          onClose={() => {}}
        />
      </I18nProvider>
    );

    const frame = await screen.findByTestId('media-preview-frame');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).not.toHaveAttribute('sandbox');
    expect(createdBlobs.at(-1)?.type).toBe('application/pdf');
    expect(screen.getByRole('link', { name: 'Download file' })).toHaveAttribute(
      'download',
      'report.pdf'
    );
  });

  it('displays an error message when reading a text file fails', async () => {
    const brokenFile = new File(['abc'], 'broken.txt', { type: 'text/plain' });
    vi.spyOn(brokenFile, 'text').mockRejectedValueOnce(new Error('Read error'));

    render(
      <I18nProvider locale="en">
        <MediaPreviewModal file={brokenFile} fileName="broken.txt" onClose={() => {}} />
      </I18nProvider>
    );

    const errEl = await screen.findByTestId('media-preview-read-error');
    expect(errEl).toHaveAttribute('role', 'alert');
    expect(errEl).toHaveTextContent('Could not read this text file.');
  });
});
