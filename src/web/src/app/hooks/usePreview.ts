import { useCallback, useState } from 'react';
import type { OpfsClient } from '../../features/storage/opfs-client';
import type { BatchController } from '../../features/transfer/batch-controller';
import type { BatchItem } from '../../features/transfer/batch-types';
import { mapTransferErrorCode } from '../test-boundary';

export interface PreviewState {
  file: Blob | File;
  name: string;
  mimeType: string;
}

export function usePreview() {
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const openPreview = useCallback(
    async (
      entry: BatchItem,
      incoming: boolean,
      batch: BatchController | null,
      historyStorage: OpfsClient | null,
      onError: (code: string) => void
    ) => {
      onError('');
      try {
        if (incoming) {
          const dir = batch?.currentDirectory;
          if (dir) {
            const handle = await dir.getFileHandle(entry.savedFileName ?? entry.name);
            const file = await handle.getFile();
            setPreview({
              file,
              name: entry.savedFileName ?? entry.name,
              mimeType: file.type || ''
            });
            return;
          }
          const fallbackFile = await historyStorage?.getFile(entry.transferId);
          if (!fallbackFile) {
            throw new Error('PARTIAL_FILE_MISSING');
          }
          setPreview({
            file: fallbackFile,
            name: entry.savedFileName ?? entry.name,
            mimeType: fallbackFile.type || ''
          });
          return;
        }

        const file = batch?.getFile(entry.transferId);
        if (!file) {
          throw new Error('PARTIAL_FILE_MISSING');
        }
        setPreview({
          file,
          name: file.name,
          mimeType: file.type || ''
        });
      } catch (err) {
        onError(mapTransferErrorCode(err, 'PARTIAL_FILE_MISSING'));
      }
    },
    []
  );

  const clearPreview = useCallback(() => {
    setPreview(null);
  }, []);

  return {
    preview,
    setPreview,
    openPreview,
    clearPreview
  };
}
