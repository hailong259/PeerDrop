export interface PreflightResult {
  valid: File[];
  zeroByteFiles: File[];
}

const CLOUD_MEDIA_EXTENSIONS =
  /\.(jpe?g|png|gif|webp|heic|heif|mov|mp4|m4v|dng|raw|cr2|nef|zip|pdf)$/i;

export function isCloudStub(file: File): boolean {
  if (file.size !== 0) return false;
  return CLOUD_MEDIA_EXTENSIONS.test(file.name) || /icloud|cloud/i.test(file.name);
}

export function filterZeroByteCloudFiles(files: readonly File[] | File[]): PreflightResult {
  const valid: File[] = [];
  const zeroByteFiles: File[] = [];
  for (const f of files) {
    if (isCloudStub(f)) {
      zeroByteFiles.push(f);
    } else {
      valid.push(f);
    }
  }
  return { valid, zeroByteFiles };
}
