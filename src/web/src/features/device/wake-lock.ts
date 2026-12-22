interface WakeLockSentinelLike {
  addEventListener(type: string, listener: () => void): void;
  release(): Promise<void>;
}

export class WakeLockManager {
  private sentinel: WakeLockSentinelLike | null = null;
  private shouldLock = false;
  private readonly visibilityHandler: (() => void) | null = null;

  constructor() {
    if (typeof document !== 'undefined') {
      this.visibilityHandler = () => {
        if (document.visibilityState === 'visible' && this.shouldLock && !this.sentinel) {
          void this.acquire();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }
  }

  get isActive(): boolean {
    return this.sentinel !== null;
  }

  async acquire(): Promise<boolean> {
    this.shouldLock = true;
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      return false;
    }
    try {
      if (this.sentinel) {
        return true;
      }
      const sentinel = await navigator.wakeLock.request('screen');
      if (!this.shouldLock) {
        void sentinel.release().catch(() => {});
        return false;
      }
      this.sentinel = sentinel;
      sentinel.addEventListener('release', () => {
        if (this.sentinel === sentinel) {
          this.sentinel = null;
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  release(): void {
    this.shouldLock = false;
    if (this.sentinel) {
      const lock = this.sentinel;
      this.sentinel = null;
      void lock.release().catch(() => {});
    }
  }

  dispose(): void {
    this.release();
    if (typeof document !== 'undefined' && this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
  }
}
