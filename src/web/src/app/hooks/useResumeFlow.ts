import { useCallback, useState } from 'react';
import type { TransferRecord } from '../../features/storage/storage-types';
import type { BatchController } from '../../features/transfer/batch-controller';
import type { ResumeAvailableEntry } from '../../features/transfer/protocol-types';
import type { TransferController } from '../../features/transfer/transfer-controller';
import { useI18n } from '../../i18n/I18nContext';
import { mapTransferErrorCode } from '../test-boundary';

export function useResumeFlow() {
  const { t, format } = useI18n();
  const [resumeRequest, setResumeRequest] = useState<TransferRecord | null>(null);
  const [remoteResumeFiles, setRemoteResumeFiles] = useState<ResumeAvailableEntry[]>([]);
  const [autoResumedPercent, setAutoResumedPercent] = useState<number | null>(null);
  const [resumeError, setResumeError] = useState('');
  const [wrongFileName, setWrongFileName] = useState<string | undefined>(undefined);

  const dismissResumeError = useCallback(() => {
    setResumeError('');
    setWrongFileName(undefined);
  }, []);

  const resetOnTransport = useCallback(() => {
    setResumeRequest(null);
    setRemoteResumeFiles([]);
    setAutoResumedPercent(null);
    setResumeError('');
    setWrongFileName(undefined);
  }, []);

  const removeRemoteResumeFile = useCallback((transferId: string) => {
    setRemoteResumeFiles(curr =>
      curr.some(f => f.transferId === transferId)
        ? curr.filter(f => f.transferId !== transferId)
        : curr
    );
  }, []);

  const resumeRecord = useCallback(
    async (
      record: TransferRecord,
      batch: BatchController | null,
      onClearFinishedBatch: () => void
    ) => {
      if (!batch) return;
      if (batch.snapshot && ['done', 'cancelled', 'rejected'].includes(batch.snapshot.stage)) {
        onClearFinishedBatch();
      }
      setResumeError('');
      try {
        await batch.resumeRecord(record);
      } catch (err) {
        setResumeError(mapTransferErrorCode(err, 'RESUME_FAILED'));
      }
    },
    []
  );

  const selectAndResume = useCallback(
    async (file: File, transfer: TransferController | null) => {
      if (!transfer || !resumeRequest) return;
      setResumeError('');
      setWrongFileName(undefined);
      try {
        await transfer.resume(file, resumeRequest);
      } catch (err) {
        const code = mapTransferErrorCode(err, 'TRANSFER_FAILED');
        if (code === 'SOURCE_MISMATCH') setWrongFileName(file.name);
        setResumeError(code);
      }
    },
    [resumeRequest]
  );

  const rejectResume = useCallback(
    (transfer: TransferController | null) => {
      try {
        if (resumeRequest) transfer?.reject(resumeRequest.manifest.transferId);
      } catch {
        // ignore reject error if channel already closed
      }
      setResumeRequest(null);
      setResumeError('');
      setWrongFileName(undefined);
    },
    [resumeRequest]
  );

  const autoResumedNotice =
    autoResumedPercent !== null
      ? format(t.app.autoResumedNotice, { percent: autoResumedPercent })
      : null;

  return {
    resumeRequest,
    setResumeRequest,
    remoteResumeFiles,
    setRemoteResumeFiles,
    autoResumedPercent,
    setAutoResumedPercent,
    autoResumedNotice,
    resumeError,
    setResumeError,
    wrongFileName,
    setWrongFileName,
    dismissResumeError,
    resetOnTransport,
    removeRemoteResumeFile,
    resumeRecord,
    selectAndResume,
    rejectResume
  };
}
