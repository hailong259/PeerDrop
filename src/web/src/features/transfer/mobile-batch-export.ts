import type { StoragePort, TransferRecord } from '../storage/storage-types';

export async function exportBatchSequentially(
  records: TransferRecord[],
  storage: StoragePort,
  delayMs = 500
): Promise<void> {
  if (typeof document === 'undefined') return;
  for (const record of records) {
    if (record.stage !== 'verified' && record.stage !== 'saved') continue;
    try {
      const file = await storage.getFile(record.manifest.transferId);
      if (!file) continue;
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = record.manifest.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    } catch {
      // continue next file
    }
  }
}
