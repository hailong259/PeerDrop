import type { BatchItemStage, BatchSnapshot, BatchStage } from './batch-types';

const stagesReceiver: Record<BatchStage, string> = {
  authorizing: 'Đang chuẩn bị nhận...',
  'awaiting-consent': 'Đang chờ chọn nơi lưu...',
  'choosing-directory': 'Đang chọn nơi lưu...',
  transferring: 'Đang nhận',
  stopped: 'Đang tạm dừng',
  done: 'Đã nhận xong toàn bộ',
  cancelled: 'Đã hủy',
  rejected: 'Lượt truyền đã kết thúc'
};

const stagesSender: Record<BatchStage, string> = {
  ...stagesReceiver,
  authorizing: 'Đang chuẩn bị file...',
  'awaiting-consent': 'Đang chờ máy kia xác nhận...',
  'choosing-directory': 'Đang chờ máy kia xác nhận...',
  transferring: 'Đang gửi',
  done: 'Đã gửi xong toàn bộ'
};

const itemsReceiver: Record<BatchItemStage, string> = {
  queued: 'Đang chờ',
  transferring: 'Đang nhận',
  verified: 'Đang hoàn tất...',
  saving: 'Đang lưu...',
  saved: 'Đã lưu',
  failed: 'Gián đoạn'
};

const itemsSender: Record<BatchItemStage, string> = {
  ...itemsReceiver,
  transferring: 'Đang gửi',
  verified: 'Đã gửi',
  saving: 'Đã gửi',
  saved: 'Đã gửi'
};

export function getBatchStageLabel(stage: BatchStage, isSend: boolean): string {
  const dict = isSend ? stagesSender : stagesReceiver;
  return dict[stage] ?? stage;
}

export function getBatchItemLabel(stage: BatchItemStage, isSend: boolean): string {
  const dict = isSend ? itemsSender : itemsReceiver;
  return dict[stage] ?? stage;
}

export function calculateBatchProgress(snapshot: BatchSnapshot | null): {
  completedBytes: number;
  totalBytes: number;
  percent: number;
} {
  if (!snapshot || !snapshot.entries || snapshot.entries.length === 0) {
    return { completedBytes: 0, totalBytes: 0, percent: 0 };
  }
  const totalBytes = snapshot.entries.reduce((total, entry) => total + entry.size, 0);
  if (snapshot.stage === 'done') {
    return { completedBytes: totalBytes, totalBytes, percent: 100 };
  }

  const savedBytes = snapshot.entries
    .filter(entry => entry.stage === 'saved')
    .reduce((total, entry) => total + entry.size, 0);

  let activeBytes = 0;
  const current = snapshot.entries[snapshot.currentIndex];
  if (current && current.stage === 'transferring') {
    const received = current.progress?.bytesReceived ?? current.progress?.bytesQueued ?? 0;
    activeBytes = Math.min(current.size, Math.max(0, received));
  }

  const completedBytes = Math.min(totalBytes, savedBytes + activeBytes);
  const percent = totalBytes > 0 ? Math.min(100, Math.round((completedBytes / totalBytes) * 100)) : 0;

  return { completedBytes, totalBytes, percent };
}

export function calculateBatchEtaSeconds(
  completedBytes: number,
  totalBytes: number,
  bytesPerSecond: number | null
): number | null {
  if (
    !Number.isFinite(completedBytes) ||
    !Number.isFinite(totalBytes) ||
    completedBytes < 0 ||
    totalBytes < 0 ||
    bytesPerSecond === null ||
    !Number.isFinite(bytesPerSecond) ||
    bytesPerSecond <= 0
  ) {
    return null;
  }
  const remaining = Math.max(0, totalBytes - completedBytes);
  return remaining / bytesPerSecond;
}

export function formatFolderName(name?: string): string {
  if (!name) return '';
  const trimmed = name.trim();
  if (trimmed === '\\' || trimmed === '/' || trimmed === '\\\\' || trimmed === '') {
    return 'Thư mục gốc ổ đĩa (\\)';
  }
  return trimmed;
}
