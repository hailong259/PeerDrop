import { formatMessage, getDictionary, getLocale, type Locale } from '../../i18n';
import type { TransferProgress } from './protocol-types';

export interface ProgressView {
  receivedPercent: number;
  durablePercent: number;
  speedText: string;
  etaText: string;
  stageLabel: string;
  stale: boolean;
}

export interface ProgressClock {
  now(): number;
  setTimeout(callback: () => void, delay: number): unknown;
  clearTimeout(handle: unknown): void;
}

export function formatUserStageLabel(
  stage: TransferProgress['stage'],
  isSend: boolean,
  locale: Locale = getLocale()
): string {
  const dict = getDictionary(locale).progress;
  const map = isSend ? dict.userSenderStages : dict.userReceiverStages;
  return map[stage] ?? stage;
}

export function formatEtaText(seconds: number | null, locale: Locale = getLocale()): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const dict = getDictionary(locale).progress;
  const rounded = Math.ceil(seconds);
  if (rounded < 60) {
    return formatMessage(dict.etaSeconds, { seconds: rounded });
  }
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem > 0
    ? formatMessage(dict.etaMinutesSeconds, { minutes: mins, seconds: rem })
    : formatMessage(dict.etaMinutes, { minutes: mins });
}

export function formatBytes(bytes: number, locale: Locale = getLocale()): string {
  if (!Number.isFinite(bytes)) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let value = Math.max(0, bytes);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  const numberLocale = locale === 'vi' ? 'vi-VN' : 'en-US';
  return `${new Intl.NumberFormat(numberLocale, { maximumFractionDigits: 1 }).format(value)} ${units[index]}`;
}

export function formatProgress(
  value: TransferProgress,
  now: number,
  locale: Locale = getLocale()
): ProgressView {
  const dict = getDictionary(locale).progress;
  const complete = ['verifying', 'verified', 'exporting', 'export-pending', 'saved'].includes(
    value.stage
  );
  const percent = (bytes: number) =>
    value.totalBytes === 0
      ? complete
        ? 100
        : 0
      : Math.max(0, Math.min(100, (bytes / value.totalBytes) * 100));
  const stale =
    value.stage === 'paused' || value.stage === 'recovering' || now - value.updatedAt > 2000;
  const active = value.stage === 'transferring' && !stale;
  return {
    receivedPercent: percent(value.bytesReceived),
    durablePercent: percent(value.durableOffset),
    stageLabel: dict.technicalStages[value.stage],
    stale,
    speedText:
      active &&
      value.bytesPerSecond !== null &&
      Number.isFinite(value.bytesPerSecond) &&
      value.bytesPerSecond > 0
        ? `${formatBytes(value.bytesPerSecond, locale)}/s`
        : '—',
    etaText:
      active &&
      value.etaSeconds !== null &&
      Number.isFinite(value.etaSeconds) &&
      value.etaSeconds >= 0
        ? formatMessage(dict.etaTechnicalSeconds, {
            seconds: Math.ceil(value.etaSeconds)
          })
        : '—'
  };
}

const defaultClock: ProgressClock = {
  now: () => performance.now(),
  setTimeout: (callback, delay) => setTimeout(callback, delay),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
};

class ThrottledProgress {
  private lastAt: number | undefined;
  private lastStage?: TransferProgress['stage'];
  private timer?: unknown;
  private pending?: TransferProgress;
  private stopped = false;

  constructor(
    private sink: (value: TransferProgress) => void,
    private interval: number,
    private clock: ProgressClock = defaultClock
  ) {}

  publish(value: TransferProgress, force = false): void {
    if (this.stopped) return;
    this.pending = { ...value };
    if (
      force ||
      this.lastAt === undefined ||
      this.lastStage !== value.stage ||
      this.clock.now() - this.lastAt >= this.interval
    ) {
      this.flush();
      return;
    }
    if (this.timer === undefined) {
      this.timer = this.clock.setTimeout(
        () => {
          this.timer = undefined;
          this.flush();
        },
        Math.max(0, this.interval - (this.clock.now() - this.lastAt))
      );
    }
  }

  private flush(): void {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    const value = this.pending;
    this.pending = undefined;
    if (!value || this.stopped) return;
    this.lastAt = this.clock.now();
    this.lastStage = value.stage;
    this.sink(value);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
  }
}

export class ProgressPublisher extends ThrottledProgress {
  constructor(sink: (value: TransferProgress) => void, clock?: ProgressClock) {
    super(sink, 500, clock);
  }
}

export class UiProgressCoalescer extends ThrottledProgress {
  constructor(sink: (value: TransferProgress) => void, clock?: ProgressClock) {
    super(sink, 200, clock);
  }
}
