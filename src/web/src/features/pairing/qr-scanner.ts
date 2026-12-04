import jsQR from 'jsqr';
import { parseInvitationUrl } from './invitation-link';

export type CameraErrorReason = 'permission' | 'not-found' | 'in-use' | 'unavailable';

export interface ScanInvitationOptions {
  onStreamReady?: () => void;
  onVideoPlaying?: () => void;
  onInvalidQr?: (raw: string) => void;
}

export class CameraUnavailableError extends Error {
  readonly reason: CameraErrorReason;

  constructor(reason: CameraErrorReason) {
    super('CAMERA_UNAVAILABLE');
    this.name = 'CameraUnavailableError';
    this.reason = reason;
  }
}

export function classifyCameraError(failure: unknown): CameraErrorReason {
  if (failure instanceof CameraUnavailableError) return failure.reason;
  const name =
    failure && typeof failure === 'object' && 'name' in failure
      ? String((failure as { name?: unknown }).name)
      : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'permission';
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return 'not-found';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return 'in-use';
  }
  return 'unavailable';
}

function waitForFrame(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const done = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(done, 125);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

type FrameDecodeResult =
  { status: 'none' } | { status: 'valid'; code: string } | { status: 'invalid'; raw: string };

function decodeFrame(frame: ImageData, expectedOrigin: string): FrameDecodeResult {
  const qr = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' });
  if (!qr) return { status: 'none' };
  const code = parseInvitationUrl(qr.data, expectedOrigin);
  if (!code) return { status: 'invalid', raw: qr.data };
  return { status: 'valid', code };
}

export async function scanInvitation(
  video: HTMLVideoElement,
  expectedOrigin: string,
  signal: AbortSignal,
  options?: ScanInvitationOptions
): Promise<string> {
  if (import.meta.env.MODE === 'test') {
    const { testQrFrame } = await import('@test-harness/app-qr-frame-boundary');
    const frame = await testQrFrame();
    signal.throwIfAborted();
    if (frame) {
      const result = decodeFrame(frame, expectedOrigin);
      if (result.status !== 'valid') throw new Error('QR_INVITATION_INVALID');
      return result.code;
    }
  }
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraUnavailableError('unavailable');
  signal.throwIfAborted();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 }
      },
      audio: false
    });
  } catch (failure) {
    if (signal.aborted) throw signal.reason;
    throw new CameraUnavailableError(classifyCameraError(failure));
  }
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const track of stream.getTracks()) track.stop();
    if (video.srcObject === stream) video.srcObject = null;
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    video.srcObject = stream;
    options?.onStreamReady?.();
    await video.play();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new CameraUnavailableError('unavailable');
    let playingNotified = false;
    for (;;) {
      signal.throwIfAborted();
      if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        if (!playingNotified) {
          playingNotified = true;
          options?.onVideoPlaying?.();
        }
        const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
        const width = Math.max(1, Math.round(video.videoWidth * scale));
        const height = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        context.drawImage(video, 0, 0, width, height);
        const result = decodeFrame(context.getImageData(0, 0, width, height), expectedOrigin);
        if (result.status === 'valid') return result.code;
        if (result.status === 'invalid') {
          if (options?.onInvalidQr) {
            options.onInvalidQr(result.raw);
          } else {
            throw new Error('QR_INVITATION_INVALID');
          }
        }
      }
      await waitForFrame(signal);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
