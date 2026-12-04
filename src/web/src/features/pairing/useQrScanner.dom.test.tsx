import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { scannerLoadSpy, jsQrMock } = vi.hoisted(() => ({
  scannerLoadSpy: vi.fn(),
  jsQrMock: vi.fn<(data: Uint8ClampedArray, w: number, h: number) => { data: string } | null>(
    () => null
  )
}));

vi.mock('jsqr', () => ({
  default: jsQrMock
}));

vi.mock('./qr-scanner', async importOriginal => {
  scannerLoadSpy();
  return importOriginal<typeof import('./qr-scanner')>();
});

import { useQrScanner } from './useQrScanner';

describe('useQrScanner (DOM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jsQrMock.mockImplementation(() => null);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(
        () =>
          ({
            data: new Uint8ClampedArray(16),
            width: 2,
            height: 2,
            colorSpace: 'srgb'
          }) as ImageData
      )
    } as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lazy-imports qr-scanner only on openCamera and stops all stream tracks on cancel', async () => {
    const stopTrack1 = vi.fn();
    const stopTrack2 = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack1 }, { stop: stopTrack2 }]
    } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => fakeStream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia }
    });

    const onCode = vi.fn(async () => {});
    const onError = vi.fn();

    const { result } = renderHook(() =>
      useQrScanner({
        canStart: () => true,
        onCode,
        onError
      })
    );

    const video = document.createElement('video');
    result.current.camera.current = video;

    expect(scannerLoadSpy).not.toHaveBeenCalled();

    act(() => {
      void result.current.openCamera();
    });

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    expect(scannerLoadSpy).toHaveBeenCalledTimes(1);
    expect(result.current.scanning).toBe(true);

    act(() => {
      result.current.cancelCamera();
    });

    await waitFor(() => {
      expect(stopTrack1).toHaveBeenCalledTimes(1);
      expect(stopTrack2).toHaveBeenCalledTimes(1);
      expect(video.srcObject).toBeNull();
    });
    expect(result.current.scanning).toBe(false);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('');
  });

  it('aborts scanning and stops all camera tracks when unmounted while active', async () => {
    const stopTrack = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack }]
    } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => fakeStream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia }
    });

    const { result, unmount } = renderHook(() =>
      useQrScanner({
        canStart: () => true,
        onCode: async () => {},
        onError: () => {}
      })
    );

    const video = document.createElement('video');
    result.current.camera.current = video;

    act(() => {
      void result.current.openCamera();
    });

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    expect(result.current.scanning).toBe(true);

    unmount();

    await waitFor(() => {
      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(video.srcObject).toBeNull();
    });
  });

  it('tracks scan phases, keeps camera alive on non-PeerDrop QR warning, and completes on valid QR', async () => {
    vi.useFakeTimers();
    try {
      const stopTrack = vi.fn();
      const fakeStream = {
        getTracks: () => [{ stop: stopTrack }]
      } as unknown as MediaStream;
      let resolveStream: ((stream: MediaStream) => void) | undefined;
      const getUserMedia = vi.fn(
        () =>
          new Promise<MediaStream>(resolve => {
            resolveStream = resolve;
          })
      );
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia }
      });

      const onCode = vi.fn(async () => {});
      const onError = vi.fn();

      const { result } = renderHook(() =>
        useQrScanner({
          canStart: () => true,
          onCode,
          onError
        })
      );

      const video = document.createElement('video');
      Object.defineProperties(video, {
        readyState: { configurable: true, get: () => 2 },
        videoWidth: { configurable: true, get: () => 640 },
        videoHeight: { configurable: true, get: () => 480 }
      });
      result.current.camera.current = video;

      expect(result.current.scanPhase).toBe('idle');

      act(() => {
        void result.current.openCamera();
      });
      expect(result.current.scanPhase).toBe('requesting');

      // Wait for dynamic import('./qr-scanner') to reach getUserMedia.
      await act(async () => {
        for (let i = 0; i < 20 && !resolveStream; i++) {
          await Promise.resolve();
        }
      });
      expect(resolveStream).toBeTypeOf('function');

      jsQrMock.mockReturnValueOnce({ data: 'https://other-site.example/qr' });
      await act(async () => {
        resolveStream!(fakeStream);
        for (let i = 0; i < 10; i++) {
          await Promise.resolve();
        }
      });

      expect(result.current.scanPhase).toBe('scanning');
      expect(result.current.invalidQrWarning).toBe(true);
      expect(stopTrack).not.toHaveBeenCalled();
      expect(onCode).not.toHaveBeenCalled();

      // Warning auto-clears after 3000ms while camera continues scanning.
      jsQrMock.mockReturnValue(null);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3100);
      });
      expect(result.current.invalidQrWarning).toBe(false);
      expect(result.current.scanPhase).toBe('scanning');

      // Valid PeerDrop URL resolves scan and stops stream.
      jsQrMock.mockReturnValueOnce({ data: `${window.location.origin}/?code=K7M4P` });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
        for (let i = 0; i < 10; i++) {
          await Promise.resolve();
        }
      });

      expect(onCode).toHaveBeenCalledWith('K7M4P');
      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(result.current.scanPhase).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('classifies camera startup failures while reporting CAMERA_UNAVAILABLE', async () => {
    const permissionError = Object.assign(new Error('Denied'), { name: 'NotAllowedError' });
    const getUserMedia = vi.fn(async () => {
      throw permissionError;
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia }
    });

    const onError = vi.fn();
    const { result } = renderHook(() =>
      useQrScanner({
        canStart: () => true,
        onCode: async () => {},
        onError
      })
    );

    result.current.camera.current = document.createElement('video');

    await act(async () => {
      await result.current.openCamera();
    });

    expect(onError).toHaveBeenLastCalledWith('CAMERA_UNAVAILABLE');
    expect(result.current.cameraErrorReason).toBe('permission');
    expect(result.current.scanPhase).toBe('idle');
  });
});
