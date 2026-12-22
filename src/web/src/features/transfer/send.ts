export const HIGH_WATER = 2097152,
  LOW_WATER = 1572864;
export function watermarksForRoute(route?: 'LAN' | 'P2P' | 'TURN'): {
  high: number;
  low: number;
} {
  if (route === 'LAN') return { high: 4 * 1024 * 1024, low: 2 * 1024 * 1024 };
  if (route === 'P2P' || route === 'TURN') return { high: 8 * 1024 * 1024, low: 4 * 1024 * 1024 };
  return { high: HIGH_WATER, low: LOW_WATER };
}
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
export function waitForLowWater(
  channel: RTCDataChannel,
  signal: AbortSignal,
  lowWater = LOW_WATER
): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (channel.readyState !== 'open') return Promise.reject(new Error('CHANNEL_CLOSED'));
  channel.bufferedAmountLowThreshold = lowWater;
  if (channel.bufferedAmount <= lowWater) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    const clean = () => {
      if (pollTimer !== undefined) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
      channel.removeEventListener('bufferedamountlow', low);
      channel.removeEventListener('close', closed);
      signal.removeEventListener('abort', aborted);
    };
    const low = () => {
      if (channel.bufferedAmount <= lowWater) {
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
    // Safety poll in case a backgrounded tab delays or drops bufferedamountlow.
    pollTimer = setInterval(() => {
      if (channel.readyState !== 'open') closed();
      else low();
    }, 150);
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
