import { useCallback, useEffect, useRef, useState } from 'react';
import {
  detectStorageCapabilities,
  requireStorageCapabilities
} from '../../features/storage/capabilities';
import { OpfsClient } from '../../features/storage/opfs-client';
import type { TransferRecord } from '../../features/storage/storage-types';
import { mapTransferErrorCode } from '../test-boundary';

const FINISHED_STAGES = ['verified', 'saved', 'export-pending'] as const;

export function filterUnfinishedRecords(records: TransferRecord[]): TransferRecord[] {
  return records.filter(r => !(FINISHED_STAGES as readonly string[]).includes(r.stage));
}

export function useStorageHistory(refreshTriggerDeps: {
  sessionId: string;
  progressStage?: string;
  batchStage?: string;
  lastSaved: string | null;
}) {
  const [historyStorage, setHistoryStorage] = useState<OpfsClient | null>(null);
  const [unfinishedRecords, setUnfinishedRecords] = useState<TransferRecord[]>([]);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let client: OpfsClient | undefined;
    void detectStorageCapabilities()
      .then(capabilities => {
        requireStorageCapabilities(capabilities);
        if (!active) return;
        client = new OpfsClient();
        setHistoryStorage(client);
      })
      .catch(() => {});
    return () => {
      active = false;
      client?.dispose();
    };
  }, []);

  const refreshUnfinished = useCallback(async (client: OpfsClient) => {
    try {
      const rows = await client.list();
      if (!mountedRef.current) return;
      setUnfinishedRecords(filterUnfinishedRecords(rows));
    } catch {
      // ignore storage list errors during teardown
    }
  }, []);

  const { sessionId, progressStage, batchStage, lastSaved } = refreshTriggerDeps;
  const isTerminalProgress =
    !progressStage ||
    ['verified', 'saved', 'export-pending', 'failed', 'cancelled'].includes(progressStage);
  const isTerminalBatch =
    !batchStage || ['done', 'cancelled', 'rejected'].includes(batchStage);
  useEffect(() => {
    if (!historyStorage || (!isTerminalProgress && !isTerminalBatch)) return;
    let active = true;
    void (async () => {
      try {
        const rows = await historyStorage.list();
        if (!active || !mountedRef.current) return;
        setUnfinishedRecords(filterUnfinishedRecords(rows));
      } catch {
        // ignore storage list errors during teardown
      }
    })();
    return () => {
      active = false;
    };
  }, [historyStorage, sessionId, isTerminalProgress, isTerminalBatch, lastSaved]);

  const discardRecord = useCallback(
    async (transferId: string, onError: (code: string) => void) => {
      if (!historyStorage) return;
      if (mountedRef.current) {
        onError('');
      }
      try {
        await historyStorage.discard(transferId);
        await refreshUnfinished(historyStorage);
      } catch (err) {
        if (mountedRef.current) {
          onError(mapTransferErrorCode(err, 'RESUME_FAILED'));
        }
      }
    },
    [historyStorage, refreshUnfinished]
  );

  return {
    historyStorage,
    unfinishedRecords,
    discardRecord
  };
}
