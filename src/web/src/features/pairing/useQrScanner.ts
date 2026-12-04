import { useCallback, useEffect, useRef, useState } from 'react';
import type { CameraErrorReason } from './qr-scanner';

export type QrScanPhase = 'idle' | 'requesting' | 'starting' | 'scanning';

export interface UseQrScannerOptions {
  canStart: () => boolean;
  onCode: (code: string) => Promise<void> | void;
  onError: (code: string) => void;
}

const INVALID_QR_WARNING_MS = 3000;

/**
 * Manages camera QR scanning lifecycle with lazy scanner import and stream track cleanup.
 */
export function useQrScanner({ canStart, onCode, onError }: UseQrScannerOptions) {
  const [scanPhase, setScanPhase] = useState<QrScanPhase>('idle');
  const [invalidQrWarning, setInvalidQrWarning] = useState(false);
  const [cameraErrorReason, setCameraErrorReason] = useState<CameraErrorReason | null>(null);
  const scanner = useRef<AbortController | null>(null);
  const camera = useRef<HTMLVideoElement>(null);
  const invalidTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const callbacksRef = useRef({ canStart, onCode, onError });

  useEffect(() => {
    callbacksRef.current = { canStart, onCode, onError };
  });

  const clearInvalidTimer = useCallback(() => {
    if (invalidTimerRef.current !== null) {
      clearTimeout(invalidTimerRef.current);
      invalidTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      scanner.current?.abort();
      scanner.current = null;
      clearInvalidTimer();
    };
  }, [clearInvalidTimer]);

  const openCamera = useCallback(async () => {
    const video = camera.current;
    if (!video || scanner.current || !callbacksRef.current.canStart()) return;

    const controlAbort = new AbortController();
    scanner.current = controlAbort;
    clearInvalidTimer();
    setInvalidQrWarning(false);
    setCameraErrorReason(null);
    setScanPhase('requesting');
    callbacksRef.current.onError('');

    let classifyError: ((failure: unknown) => CameraErrorReason) | null = null;
    try {
      const qrScanner = await import('./qr-scanner');
      classifyError = qrScanner.classifyCameraError;
      const code = await qrScanner.scanInvitation(
        video,
        window.location.origin,
        controlAbort.signal,
        {
          onStreamReady: () => {
            if (scanner.current === controlAbort && !controlAbort.signal.aborted) {
              setScanPhase('starting');
            }
          },
          onVideoPlaying: () => {
            if (scanner.current === controlAbort && !controlAbort.signal.aborted) {
              setScanPhase('scanning');
            }
          },
          onInvalidQr: () => {
            if (scanner.current !== controlAbort || controlAbort.signal.aborted) return;
            setInvalidQrWarning(true);
            clearInvalidTimer();
            invalidTimerRef.current = setTimeout(() => {
              invalidTimerRef.current = null;
              setInvalidQrWarning(false);
            }, INVALID_QR_WARNING_MS);
          }
        }
      );
      if (!controlAbort.signal.aborted) {
        clearInvalidTimer();
        setInvalidQrWarning(false);
        await callbacksRef.current.onCode(code);
      }
    } catch (failure) {
      if (!controlAbort.signal.aborted) {
        if (failure instanceof Error && failure.message === 'QR_INVITATION_INVALID') {
          callbacksRef.current.onError('QR_INVITATION_INVALID');
        } else {
          setCameraErrorReason(classifyError ? classifyError(failure) : 'unavailable');
          callbacksRef.current.onError('CAMERA_UNAVAILABLE');
        }
      }
    } finally {
      if (scanner.current === controlAbort) {
        scanner.current = null;
        clearInvalidTimer();
        setInvalidQrWarning(false);
        setScanPhase('idle');
      }
    }
  }, [clearInvalidTimer]);

  const cancelCamera = useCallback(() => {
    scanner.current?.abort();
    scanner.current = null;
    clearInvalidTimer();
    setInvalidQrWarning(false);
    setScanPhase('idle');
  }, [clearInvalidTimer]);

  return {
    camera,
    scanning: scanPhase !== 'idle',
    scanPhase,
    invalidQrWarning,
    cameraErrorReason,
    openCamera,
    cancelCamera
  };
}
