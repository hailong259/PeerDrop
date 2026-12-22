import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WakeLockManager } from './wake-lock';

describe('WakeLockManager', () => {
  let releaseMock: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let requestMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    releaseMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    requestMock = vi.fn().mockResolvedValue({
      addEventListener: vi.fn(),
      release: releaseMock
    });
    vi.stubGlobal('navigator', { wakeLock: { request: requestMock } });
  });

  it('acquire_requests_screen_lock_when_api_supported', async () => {
    const manager = new WakeLockManager();
    const locked = await manager.acquire();
    expect(locked).toBe(true);
    expect(requestMock).toHaveBeenCalledWith('screen');
    expect(manager.isActive).toBe(true);
  });

  it('release_releases_sentinel_and_clears_active_flag', async () => {
    const manager = new WakeLockManager();
    await manager.acquire();
    manager.release();
    expect(releaseMock).toHaveBeenCalled();
    expect(manager.isActive).toBe(false);
  });

  it('releases_sentinel_when_release_called_during_pending_acquire', async () => {
    let resolveReq!: (s: { addEventListener: () => void; release: () => Promise<void> }) => void;
    requestMock.mockReturnValueOnce(
      new Promise(resolve => {
        resolveReq = resolve;
      })
    );
    const manager = new WakeLockManager();
    const acquirePromise = manager.acquire();
    manager.release();
    resolveReq({ addEventListener: vi.fn(), release: releaseMock });
    await expect(acquirePromise).resolves.toBe(false);
    expect(releaseMock).toHaveBeenCalledOnce();
    expect(manager.isActive).toBe(false);
  });
});
