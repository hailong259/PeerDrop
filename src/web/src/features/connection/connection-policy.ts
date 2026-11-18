export const INITIAL_ICE_TIMEOUT=20000;
export const DISCONNECT_GRACE=5000;
export const RESTART_TIMEOUT=20000;
export function directIceServers(servers:RTCIceServer[]):RTCIceServer[]{
  return servers.map(server=>{
    const urls=typeof server.urls==='string'?[server.urls]:server.urls;
    if(!urls?.length||urls.some(url=>!/^stuns?:[^\s]+$/i.test(url))||server.username||server.credential)throw new Error('STUN_ONLY');
    return {urls:[...urls]};
  });
}
export function containsRelay(value:string){return /\btyp\s+relay\b/i.test(value);}
