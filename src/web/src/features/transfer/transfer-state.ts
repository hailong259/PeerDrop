import type { TransferProgress } from './protocol-types';
export function isTransferActive(value: TransferProgress | null) {
  return (
    !!value &&
    !['idle', 'verified', 'saved', 'export-pending', 'cancelled', 'failed'].includes(value.stage)
  );
}
export class ProgressRateEstimator {
  private id = '';
  private samples: { at: number; bytes: number }[] = [];
  update(value: TransferProgress, now: number): TransferProgress {
    if (this.id !== value.transferId || value.bytesReceived < (this.samples.at(-1)?.bytes ?? 0)) {
      this.id = value.transferId;
      this.samples = [];
    }
    if (value.stage !== 'transferring') {
      this.samples = [];
      return { ...value, bytesPerSecond: null, etaSeconds: null };
    }
    const last = this.samples.at(-1);
    if (last && now - last.at > 2000) this.samples = [];
    while (this.samples.length > 1 && (this.samples[0]?.at ?? now) < now - 2000)
      this.samples.shift();
    const first = this.samples[0];
    const elapsed = first ? now - first.at : 0;
    const speed =
      first && elapsed >= 100 && value.bytesReceived >= first.bytes
        ? ((value.bytesReceived - first.bytes) * 1000) / elapsed
        : null;
    if (!this.samples.length || now - this.samples.at(-1)!.at >= 100) {
      this.samples.push({ at: now, bytes: value.bytesReceived });
      if (this.samples.length > 21) this.samples.shift();
    }
    return {
      ...value,
      bytesPerSecond: speed,
      etaSeconds:
        speed && speed > 0 ? Math.max(0, (value.totalBytes - value.bytesReceived) / speed) : null
    };
  }
}
