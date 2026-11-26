import jsQR from 'jsqr';
import { parseInvitationUrl } from './invitation-link';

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

function readCode(frame: ImageData, expectedOrigin: string): string | null {
  const qr = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' });
  if (!qr) return null;
  const code = parseInvitationUrl(qr.data, expectedOrigin);
  if (!code) throw new Error('QR_INVITATION_INVALID');
  return code;
}

export async function scanInvitation(
  video: HTMLVideoElement,
  expectedOrigin: string,
  signal: AbortSignal
): Promise<string> {
  if (import.meta.env.MODE === 'test') {
    const { testQrFrame } = await import('../../../tests/harness/app-qr-frame-boundary');
    const frame = await testQrFrame();
    signal.throwIfAborted();
    if (frame) {
      const code = readCode(frame, expectedOrigin);
      if (!code) throw new Error('QR_INVITATION_INVALID');
      return code;
    }
  }
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('CAMERA_UNAVAILABLE');
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } },
    audio: false
  });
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
    await video.play();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('CAMERA_UNAVAILABLE');
    for (;;) {
      signal.throwIfAborted();
      if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
        const width = Math.max(1, Math.round(video.videoWidth * scale));
        const height = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        context.drawImage(video, 0, 0, width, height);
        const code = readCode(context.getImageData(0, 0, width, height), expectedOrigin);
        if (code) return code;
      }
      await waitForFrame(signal);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
