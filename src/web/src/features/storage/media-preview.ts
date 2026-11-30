const SAFE_MIME_REGEX =
  /^(image\/(png|jpeg|jpg|gif|webp|avif|svg\+xml)|video\/(mp4|webm)|audio\/(mpeg|wav|ogg|mp4|aac)|application\/pdf|text\/plain)(;|$)/i;
const DANGEROUS_EXT_REGEX =
  /\.(exe|bat|cmd|sh|apk|msi|dll|com|ps1|vbs|jar|scr|bin|app|dmg|iso|vbe|wsf|cpl)$/i;
const SAFE_EXT_REGEX =
  /\.(png|jpe?g|gif|webp|avif|svg|mp4|webm|mp3|wav|ogg|m4a|aac|pdf|txt|log|md|json|csv)$/i;

export function canPreviewMedia(mimeType: string, fileName: string): boolean {
  if (DANGEROUS_EXT_REGEX.test(fileName)) {
    return false;
  }
  if (SAFE_MIME_REGEX.test(mimeType)) {
    return true;
  }
  if (!mimeType || mimeType === 'application/octet-stream') {
    return SAFE_EXT_REGEX.test(fileName);
  }
  return false;
}

export type PreviewCategory = 'image' | 'video' | 'audio' | 'pdf' | 'text';

export function getPreviewCategory(mimeType: string, fileName: string): PreviewCategory | null {
  if (!canPreviewMedia(mimeType, fileName)) return null;
  const mimeBase = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  const lowerName = fileName.toLowerCase();
  if (mimeBase.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(lowerName))
    return 'image';
  if (mimeBase.startsWith('video/') || /\.(mp4|webm)$/i.test(lowerName)) return 'video';
  if (mimeBase.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac)$/i.test(lowerName)) return 'audio';
  if (mimeBase === 'application/pdf' || lowerName.endsWith('.pdf')) return 'pdf';
  if (mimeBase.startsWith('text/') || /\.(txt|log|md|json|csv)$/i.test(lowerName)) return 'text';
  return null;
}
