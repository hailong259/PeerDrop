import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  formatBytes,
  formatEtaText,
  formatProgress,
  formatUserStageLabel,
  ProgressPublisher,
  UiProgressCoalescer,
  type ProgressClock
} from './progress';
import type { TransferProgress } from './protocol-types';
import { ProgressRateEstimator } from './transfer-state';

const snapshot: TransferProgress = {
  transferId: '550e8400-e29b-41d4-a716-446655440000',
  stage: 'transferring',
  bytesQueued: 100,
  bytesReceived: 100,
  durableOffset: 50,
  totalBytes: 100,
  bytesPerSecond: 100,
  etaSeconds: 1,
  updatedAt: 1000
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function fixture() {
  let now = 0;
  const clock: ProgressClock = {
    now: () => now,
    setTimeout: (fn, delay) => setTimeout(fn, delay),
    clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>)
  };
  return {
    clock,
    advance: async (ms: number) => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
    }
  };
}

it('queued_received_durable_verified_saved_are_distinct', () => {
  const view = formatProgress(snapshot, 1000);
  expect(view.receivedPercent).toBe(100);
  expect(view.durablePercent).toBe(50);
  expect(view.stageLabel).not.toBe('Saved');
  expect(formatProgress({ ...snapshot, stage: 'verified' }, 1000).stageLabel).toBe('Verified');
  expect(formatProgress({ ...snapshot, stage: 'saved' }, 1000).stageLabel).toBe('Saved');
});

it('zero_byte_progress_is_finite', () => {
  const view = formatProgress(
    {
      ...snapshot,
      totalBytes: 0,
      bytesQueued: 0,
      bytesReceived: 0,
      durableOffset: 0,
      stage: 'verified'
    },
    1000
  );
  expect(Number.isFinite(view.receivedPercent)).toBe(true);
  expect(Number.isFinite(view.durablePercent)).toBe(true);
  expect(view.durablePercent).toBe(100);
});

it('publisher_limits_to_500_ms_but_flushes_stage_change', async () => {
  const f = fixture();
  const sent: TransferProgress[] = [];
  const publisher = new ProgressPublisher(value => sent.push(value), f.clock);
  publisher.publish(snapshot);
  publisher.publish({ ...snapshot, bytesReceived: 99 });
  expect(sent).toHaveLength(1);
  await f.advance(499);
  expect(sent).toHaveLength(1);
  await f.advance(1);
  expect(sent).toHaveLength(2);
  expect(sent.at(-1)!.bytesReceived).toBe(99);
  publisher.publish({ ...snapshot, stage: 'verifying' });
  expect(sent.at(-1)!.stage).toBe('verifying');
  expect(sent).toHaveLength(3);
  publisher.publish({ ...snapshot, stage: 'verifying', durableOffset: 100 });
  publisher.stop();
  await f.advance(1000);
  expect(sent).toHaveLength(3);
});

it('ui_coalesces_updates_to_200_ms', async () => {
  const f = fixture();
  const rendered: TransferProgress[] = [];
  const ui = new UiProgressCoalescer(value => rendered.push(value), f.clock);
  ui.publish(snapshot);
  for (let i = 0; i < 100; i++) ui.publish({ ...snapshot, bytesQueued: i });
  await f.advance(199);
  expect(rendered).toHaveLength(1);
  await f.advance(1);
  expect(rendered).toHaveLength(2);
  expect(rendered.at(-1)!.bytesQueued).toBe(99);
  ui.stop();
});

it('paused_progress_is_stale_and_eta_is_hidden', () => {
  const paused = formatProgress({ ...snapshot, stage: 'paused' }, 1000);
  expect(paused.stale).toBe(true);
  expect(paused.etaText).toBe('—');
  expect(paused.speedText).toBe('—');
  expect(formatProgress(snapshot, 3001).stale).toBe(true);
  expect(formatProgress(snapshot, 1000).speedText).toContain('/s');
});

it('rate_excludes_preparation_and_does_not_invent_bytes_during_a_stall', () => {
  const estimator = new ProgressRateEstimator();
  const base = { ...snapshot, totalBytes: 1000, bytesReceived: 0, durableOffset: 0 };
  estimator.update({ ...base, stage: 'preparing' }, 0);
  estimator.update({ ...base, stage: 'awaiting-consent' }, 10000);
  estimator.update(base, 20000);
  const running = estimator.update({ ...base, bytesReceived: 100 }, 20100);
  expect(running.bytesPerSecond).toBe(1000);
  expect(running.etaSeconds).toBe(0.9);
  const stalled = estimator.update({ ...base, bytesReceived: 100 }, 23100);
  expect(stalled.bytesReceived).toBe(100);
  expect(stalled.etaSeconds).toBeNull();
});

it('formatBytes_formats_consumer_units_and_handles_edge_cases', () => {
  expect(formatBytes(0)).toBe('0 B');
  expect(formatBytes(512)).toBe('512 B');
  expect(formatBytes(1024)).toBe('1 KB');
  expect(formatBytes(1536)).toBe('1.5 KB');
  expect(formatBytes(1536, 'vi')).toBe('1,5 KB');
  expect(formatBytes(1048576)).toBe('1 MB');
  expect(formatBytes(1073741824)).toBe('1 GB');
  expect(formatBytes(1024 ** 4)).toBe('1 TB');
  expect(formatBytes(1024 ** 5)).toBe('1 PB');
  expect(formatBytes(2048 * 1024 ** 5)).toBe('2,048 PB');
  expect(formatBytes(-5)).toBe('0 B');
  expect(formatBytes(Number.NaN)).toBe('0 B');
  expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
  expect(formatBytes(Number.NEGATIVE_INFINITY)).toBe('0 B');
});

it('formatUserStageLabel_maps_all_sender_and_receiver_stages', () => {
  expect(formatUserStageLabel('idle', true)).toBe('Ready');
  expect(formatUserStageLabel('idle', false)).toBe('Ready');
  expect(formatUserStageLabel('preparing', true)).toBe('Preparing file...');
  expect(formatUserStageLabel('preparing', false)).toBe('Preparing to receive...');
  expect(formatUserStageLabel('awaiting-consent', true)).toBe('Waiting for peer confirmation...');
  expect(formatUserStageLabel('awaiting-consent', false)).toBe('Waiting for save folder...');
  expect(formatUserStageLabel('transferring', true)).toBe('Sending');
  expect(formatUserStageLabel('transferring', false)).toBe('Receiving');
  expect(formatUserStageLabel('recovering', true)).toBe('Reconnecting...');
  expect(formatUserStageLabel('recovering', false)).toBe('Preparing to resume...');
  expect(formatUserStageLabel('paused', true)).toBe('Paused');
  expect(formatUserStageLabel('paused', false)).toBe('Paused');
  expect(formatUserStageLabel('verifying', true)).toBe('Finalizing on receiver...');
  expect(formatUserStageLabel('verifying', false)).toBe('Finalizing & saving file...');
  expect(formatUserStageLabel('verified', true)).toBe('Finalizing on receiver...');
  expect(formatUserStageLabel('verified', false)).toBe('Finalizing & saving file...');
  expect(formatUserStageLabel('exporting', true)).toBe('Finalizing on receiver...');
  expect(formatUserStageLabel('exporting', false)).toBe('Finalizing & saving file...');
  expect(formatUserStageLabel('export-pending', true)).toBe('Finalizing on receiver...');
  expect(formatUserStageLabel('export-pending', false)).toBe('Finalizing & saving file...');
  expect(formatUserStageLabel('saved', true)).toBe('Sent');
  expect(formatUserStageLabel('saved', false)).toBe('Saved');
  expect(formatUserStageLabel('cancelled', true)).toBe('Cancelled');
  expect(formatUserStageLabel('cancelled', false)).toBe('Cancelled');
  expect(formatUserStageLabel('failed', true)).toBe('Interrupted');
  expect(formatUserStageLabel('failed', false)).toBe('Interrupted');
  expect(formatUserStageLabel('saved', false, 'vi')).toBe('Đã lưu');
});

it('formatEtaText_formats_durations_and_handles_invalid_inputs', () => {
  expect(formatEtaText(0)).toBe('~0s left');
  expect(formatEtaText(0.2)).toBe('~1s left');
  expect(formatEtaText(9)).toBe('~9s left');
  expect(formatEtaText(59.1)).toBe('~1m left');
  expect(formatEtaText(60)).toBe('~1m left');
  expect(formatEtaText(65)).toBe('~1m 5s left');
  expect(formatEtaText(65, 'vi')).toBe('Còn khoảng 1 phút 5 giây');
  expect(formatEtaText(null)).toBe('—');
  expect(formatEtaText(-1)).toBe('—');
  expect(formatEtaText(Number.NaN)).toBe('—');
  expect(formatEtaText(Number.POSITIVE_INFINITY)).toBe('—');
  expect(formatEtaText(Number.NEGATIVE_INFINITY)).toBe('—');
});
