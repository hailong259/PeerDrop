export const HIGH_WATER = 2097152,
  LOW_WATER = 1572864;
export function waitForChange(
  condition: () => boolean,
  events: EventTarget,
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (condition()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const clean = () => {
      events.removeEventListener('change', changed);
      signal.removeEventListener('abort', aborted);
    };
    const changed = () => {
      if (condition()) {
        clean();
        resolve();
      }
    };
    const aborted = () => {
      clean();
      reject(signal.reason);
    };
    events.addEventListener('change', changed);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
    else changed();
  });
}
export function waitForLowWater(channel: RTCDataChannel, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (channel.readyState !== 'open') return Promise.reject(new Error('CHANNEL_CLOSED'));
  channel.bufferedAmountLowThreshold = LOW_WATER;
  if (channel.bufferedAmount <= LOW_WATER) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const clean = () => {
      channel.removeEventListener('bufferedamountlow', low);
      channel.removeEventListener('close', closed);
      signal.removeEventListener('abort', aborted);
    };
    const low = () => {
      if (channel.bufferedAmount <= LOW_WATER) {
        clean();
        resolve();
      }
    };
    const closed = () => {
      clean();
      reject(new Error('CHANNEL_CLOSED'));
    };
    const aborted = () => {
      clean();
      reject(signal.reason);
    };
    channel.addEventListener('bufferedamountlow', low);
    channel.addEventListener('close', closed);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
    else if (channel.readyState !== 'open') closed();
    else low();
  });
}
export async function digestBlock(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  );
  return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
}
