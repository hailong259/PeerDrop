import { describe, it, expect } from 'vitest';
import { canPreviewMedia, getPreviewCategory } from './media-preview';

describe('media-preview whitelist', () => {
  it('permits_safe_media_types', () => {
    expect(canPreviewMedia('image/png', 'photo.png')).toBe(true);
    expect(canPreviewMedia('video/mp4', 'movie.mp4')).toBe(true);
    expect(canPreviewMedia('application/pdf', 'doc.pdf')).toBe(true);
    expect(canPreviewMedia('text/plain', 'notes.txt')).toBe(true);
    expect(canPreviewMedia('text/plain; charset=utf-8', 'notes.txt')).toBe(true);
  });

  it('rejects_dangerous_or_unsupported_extensions_and_unanchored_mimes', () => {
    expect(canPreviewMedia('application/x-msdownload', 'malware.exe')).toBe(false);
    expect(canPreviewMedia('text/plain', 'script.bat')).toBe(false);
    expect(canPreviewMedia('application/octet-stream', 'archive.zip')).toBe(false);
    expect(canPreviewMedia('text/plain-html', 'evil.bin')).toBe(false);
    expect(canPreviewMedia('application/pdf+html', 'evil.bin')).toBe(false);
    expect(canPreviewMedia('image/pngx', 'evil.bin')).toBe(false);
  });

  it('identifies_preview_categories_correctly', () => {
    expect(getPreviewCategory('image/jpeg', 'photo.jpg')).toBe('image');
    expect(getPreviewCategory('video/mp4', 'clip.mp4')).toBe('video');
    expect(getPreviewCategory('audio/mpeg', 'song.mp3')).toBe('audio');
    expect(getPreviewCategory('application/pdf', 'doc.pdf')).toBe('pdf');
    expect(getPreviewCategory('text/plain', 'readme.txt')).toBe('text');
    expect(getPreviewCategory('application/octet-stream', 'unknown.bin')).toBe(null);
  });
});
