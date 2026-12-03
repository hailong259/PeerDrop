import { HIGH_WATER } from './send';

const KEEPALIVE_INTERVAL_MS = 15_000;
const KEEPALIVE_TIMEOUT_MS = 45_000;
const HIDDEN_KEEPALIVE_TIMEOUT_MS = 120_000;

interface KeepaliveOptions {
  channel: RTCDataChannel;
  isDisposed: () => boolean;
  sendPing: () => void;
  onTimeout?: () => void;
}

/**
 * Monitors DataChannel liveness with tolerance for backgrounded or suspended tabs.
 */
export class KeepaliveMonitor {
  private timer?: ReturnType<typeof setInterval>;
  private lastInboundAt = 0;
  private lastTickAt = 0;
  private stopLifecycleListeners?: () => void;

  constructor(private readonly options: KeepaliveOptions) {}

  recordInbound(now = Date.now()) {
    this.lastInboundAt = now;
  }

  start() {
    if (
      this.timer !== undefined ||
      this.options.isDisposed() ||
      this.options.channel.readyState !== 'open'
    ) {
      return;
    }

    const initialNow = Date.now();
    this.lastInboundAt = initialNow;
    this.lastTickAt = initialNow;

    const onTabResume = () => {
      if (this.options.isDisposed() || this.options.channel.readyState !== 'open') {
        this.stop();
        return;
      }
      const now = Date.now();
      this.lastInboundAt = now;
      this.lastTickAt = now;
      this.dispatchPing();
    };

    const doc = typeof document !== 'undefined' ? document : undefined;
    if (doc && typeof doc.addEventListener === 'function') {
      const handleVisibility = () => {
        if (doc.visibilityState === 'visible') onTabResume();
      };
      doc.addEventListener('visibilitychange', handleVisibility);
      doc.addEventListener('resume', onTabResume);
      this.stopLifecycleListeners = () => {
        if (typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('visibilitychange', handleVisibility);
          doc.removeEventListener('resume', onTabResume);
        }
      };
    }

    this.timer = setInterval(() => {
      if (this.options.isDisposed() || this.options.channel.readyState !== 'open') {
        this.stop();
        return;
      }
      const now = Date.now();
      const elapsedSinceTick = now - this.lastTickAt;
      this.lastTickAt = now;
      const isHidden = doc?.visibilityState === 'hidden';
      // A gap longer than any throttled interval means the page was suspended/frozen. When hidden,
      // background throttling (~60s) never produces a gap above HIDDEN_KEEPALIVE_TIMEOUT_MS, so only a
      // real OS suspend does; Safari/iOS may run this tick before dispatching visibilitychange.
      const suspendThreshold = isHidden ? HIDDEN_KEEPALIVE_TIMEOUT_MS : KEEPALIVE_INTERVAL_MS * 2;
      if (elapsedSinceTick > suspendThreshold) {
        this.lastInboundAt = now;
        this.dispatchPing();
        return;
      }
      const silenceTimeout = isHidden ? HIDDEN_KEEPALIVE_TIMEOUT_MS : KEEPALIVE_TIMEOUT_MS;
      if (now - this.lastInboundAt >= silenceTimeout) {
        this.stop();
        if (this.options.onTimeout) this.options.onTimeout();
        else this.options.channel.close();
        return;
      }
      this.dispatchPing();
    }, KEEPALIVE_INTERVAL_MS);
  }

  stop() {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.stopLifecycleListeners?.();
    this.stopLifecycleListeners = undefined;
  }

  private dispatchPing() {
    if (this.options.channel.bufferedAmount <= HIGH_WATER) {
      try {
        this.options.sendPing();
      } catch {
        // Ignore transient channel errors during shutdown
      }
    }
  }
}
