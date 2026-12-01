import { useCallback, useEffect, useRef, useState } from 'react';

export interface UseQrScannerOptions {
  canStart: () => boolean;
  onCode: (code: string) => Promise<void> | void;
  onError: (code: string) => void;
}

/**
 * Manages camera QR scanning lifecycle with lazy scanner import and stream track cleanup.
 */
export function useQrScanner({ canStart, onCode, onError }: UseQrScannerOptions) {
  const [scanning, setScanning] = useState(false);
  const scanner = useRef<AbortController | null>(null);
  const camera = useRef<HTMLVideoElement>(null);
  const callbacksRef = useRef({ canStart, onCode, onError });

  useEffect(() => {
    callbacksRef.current = { canStart, onCode, onError };
  });

  useEffect(() => {
    return () => {
      scanner.current?.abort();
      scanner.current = null;
    };
  }, []);

  const openCamera = useCallback(async () => {
    const video = camera.current;
    if (!video || scanner.current || !callbacksRef.current.canStart()) return;

    const controlAbort = new AbortController();
    scanner.current = controlAbort;
    setScanning(true);
    callbacksRef.current.onError('');

    try {
      const { scanInvitation } = await import('./qr-scanner');
      const code = await scanInvitation(video, window.location.origin, controlAbort.signal);
      if (!controlAbort.signal.aborted) {
        await callbacksRef.current.onCode(code);
      }
    } catch (failure) {
      if (!controlAbort.signal.aborted) {
        callbacksRef.current.onError(
          failure instanceof Error && failure.message === 'QR_INVITATION_INVALID'
            ? 'QR_INVITATION_INVALID'
            : 'CAMERA_UNAVAILABLE'
        );
      }
    } finally {
      if (scanner.current === controlAbort) {
        scanner.current = null;
        setScanning(false);
      }
    }
  }, []);

  const cancelCamera = useCallback(() => {
    scanner.current?.abort();
    scanner.current = null;
    setScanning(false);
  }, []);

  return {
    camera,
    scanning,
    openCamera,
    cancelCamera
  };
}
