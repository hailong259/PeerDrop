export const INITIAL_ICE_TIMEOUT = 20000;
export const DIRECT_ICE_TIMEOUT = 7000;
export const TURN_ICE_TIMEOUT = 12000;
export const LOCAL_HEAD_START_MS = 250;
export const DISCONNECT_GRACE = 5000;
export const NETWORK_CHANGE_GRACE = 1500;
export const RESTART_TIMEOUT = 20000;
export const RESTART_COOLDOWN_MS = 3000;
export const MAX_ICE_RESTARTS_PER_PC = 3;
const RECONNECT_DELAYS_MS = [8000, 15000, 30000] as const;
const INTERRUPTED_RECONNECT_DELAYS_MS = [500, 2000, 5000, 10000, 20000, 30000] as const;
/**
 * Delay before automatic reconnect attempt `attempt` (0-based) after the peer connection failed.
 * An interrupted transfer retries fast so it can resume; otherwise the original backoff applies.
 */
export function reconnectDelay(attempt: number, interrupted: boolean): number {
  const delays = interrupted ? INTERRUPTED_RECONNECT_DELAYS_MS : RECONNECT_DELAYS_MS;
  const index = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return delays[Math.min(index, delays.length - 1)]!;
}
export function hasTurnServer(servers: RTCIceServer[]): boolean {
  return servers.some(server => {
    const urls = typeof server.urls === 'string' ? [server.urls] : server.urls;
    return Boolean(urls?.some(url => /^turns?:/i.test(url)));
  });
}
export function stripTurnServers(servers: RTCIceServer[]): RTCIceServer[] {
  const result: RTCIceServer[] = [];
  for (const server of servers) {
    const urls = (typeof server.urls === 'string' ? [server.urls] : server.urls).filter(
      url => !/^turns?:/i.test(url)
    );
    if (urls.length) result.push({ urls });
  }
  return result;
}
export function directIceServers(servers: RTCIceServer[], allowTurn = false): RTCIceServer[] {
  return servers.map(server => {
    const urls = typeof server.urls === 'string' ? [server.urls] : server.urls;
    if (!urls?.length) throw new Error('STUN_ONLY');
    if (!allowTurn) {
      if (urls.some(url => !/^stuns?:[^\s]+$/i.test(url)) || server.username || server.credential)
        throw new Error('STUN_ONLY');
      return { urls: [...urls] };
    }
    if (urls.some(url => !/^(stuns?|turns?):[^\s]+$/i.test(url))) throw new Error('STUN_ONLY');
    const result: RTCIceServer = { urls: [...urls] };
    if (server.username) result.username = server.username;
    if (server.credential) result.credential = server.credential;
    return result;
  });
}
export function containsRelay(value: string) {
  return /\btyp\s+relay\b/i.test(value);
}
export function containsSrflx(value: string) {
  return /\btyp\s+srflx\b/i.test(value);
}
