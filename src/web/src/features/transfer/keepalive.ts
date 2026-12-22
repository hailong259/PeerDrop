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
  private probeWaiters = new Set<(alive: boolean) => void>();

  constructor(private readonly options: KeepaliveOptions) {}

  recordInbound(now = Date.now()) {
    this.lastInboundAt = now;
    if (this.probeWaiters.size > 0) {
      for (const settle of this.probeWaiters) settle(true);
      this.probeWaiters.clear();
    }
  }

  probe(timeoutMs = 1500): Promise<boolean> {
    if (this.options.isDisposed() || this.options.channel.readyState !== 'open') {
      return Promise.resolve(false);
    }
    return new Promise<boolean>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (alive: boolean) => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        this.probeWaiters.delete(settle);
        resolve(alive);
      };
      this.probeWaiters.add(settle);
      timer = setTimeout(() => settle(false), timeoutMs);
      this.dispatchPing();
    });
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

    let hiddenSince: number | undefined;
    let wakeProbeTimer: ReturnType<typeof setTimeout> | undefined;
    const clearWakeProbe = () => {
      if (wakeProbeTimer !== undefined) {
        clearTimeout(wakeProbeTimer);
        wakeProbeTimer = undefined;
      }
    };

    const onTabResume = () => {
      if (this.options.isDisposed() || this.options.channel.readyState !== 'open') {
        this.stop();
        return;
      }
      const now = Date.now();
      const hiddenDuration = hiddenSince !== undefined ? now - hiddenSince : 0;
      hiddenSince = undefined;
      this.lastInboundAt = now;
      this.lastTickAt = now;
      this.dispatchPing();
      if (hiddenDuration > 5000 && this.options.onTimeout) {
        const probeStartedAt = now;
        clearWakeProbe();
        wakeProbeTimer = setTimeout(() => {
          wakeProbeTimer = undefined;
          if (this.options.isDisposed() || this.options.channel.readyState !== 'open') return;
          if (this.lastInboundAt <= probeStartedAt) {
            this.lastInboundAt = Date.now();
            this.options.onTimeout?.();
          }
        }, 3000);
      }
    };

    const doc = typeof document !== 'undefined' ? document : undefined;
    if (doc && typeof doc.addEventListener === 'function') {
      const handleVisibility = () => {
        if (doc.visibilityState === 'hidden') {
          hiddenSince = Date.now();
          clearWakeProbe();
        } else if (doc.visibilityState === 'visible') {
          onTabResume();
        }
      };
      doc.addEventListener('visibilitychange', handleVisibility);
      doc.addEventListener('resume', onTabResume);
      this.stopLifecycleListeners = () => {
        clearWakeProbe();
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
        if (this.options.onTimeout) {
          this.lastInboundAt = now;
          this.options.onTimeout();
        } else {
          this.stop();
          this.options.channel.close();
        }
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
    if (this.probeWaiters.size > 0) {
      for (const settle of this.probeWaiters) settle(false);
      this.probeWaiters.clear();
    }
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
