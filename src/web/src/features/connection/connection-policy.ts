export const INITIAL_ICE_TIMEOUT = 20000;
export const DISCONNECT_GRACE = 5000;
export const RESTART_TIMEOUT = 20000;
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
