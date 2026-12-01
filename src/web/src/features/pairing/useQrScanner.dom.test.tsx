import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const scannerLoadSpy = vi.fn();

vi.mock('./qr-scanner', async importOriginal => {
  scannerLoadSpy();
  return importOriginal<typeof import('./qr-scanner')>();
});

import { useQrScanner } from './useQrScanner';

describe('useQrScanner (DOM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => new ImageData(2, 2))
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
});
