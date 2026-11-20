export interface PreflightResult {
  valid: File[];
  zeroByteFiles: File[];
}

export function filterZeroByteCloudFiles(files: readonly File[] | File[]): PreflightResult {
  const valid: File[] = [];
  const zeroByteFiles: File[] = [];
  for (const f of files) {
    if (f.size === 0) {
      zeroByteFiles.push(f);
    } else {
      valid.push(f);
    }
  }
  return { valid, zeroByteFiles };
}
