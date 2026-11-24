export type ConnectionRouteType = 'LAN' | 'P2P' | 'TURN';

function isLocalAddress(address: unknown): boolean {
  if (typeof address !== 'string') return false;
  const normalized = address.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!normalized) return false;
  if (normalized.endsWith('.local')) return true;
  const ipv4 = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;
  const v4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4);
  if (v4Match) {
    const [a, b, c, d] = v4Match.slice(1).map(Number);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    return (
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  return normalized === '::1' || /^fe[89ab][0-9a-f]:/.test(normalized) || /^f[cd][0-9a-f]{2}:/.test(normalized);
}

function isLanCandidate(cand: any): boolean {
  if (!cand) return false;
  if (cand.candidateType === 'host') return true;
  if (cand.candidateType === 'prflx') return isLocalAddress(cand.address ?? cand.ip);
  return false;
}

function findSelectedPair(stats: RTCStatsReport): any {
  let selectedByField: any = null;
  let nominatedSucceeded: any = null;
  let firstSucceeded: any = null;
  let fallback: any = null;

  for (const report of stats.values()) {
    if (report.type === 'transport' && typeof report.selectedCandidatePairId === 'string') {
      const pair = stats.get(report.selectedCandidatePairId);
      if (pair) return pair;
    }
    if (report.type === 'candidate-pair') {
      if (report.selected === true && !selectedByField) selectedByField = report;
      if (report.state === 'succeeded') {
        if (report.nominated === true && !nominatedSucceeded) nominatedSucceeded = report;
        if (!firstSucceeded) firstSucceeded = report;
      }
      if (!fallback) fallback = report;
    }
  }

  return selectedByField ?? nominatedSucceeded ?? firstSucceeded ?? fallback;
}

export async function inspectConnectionRoute(pc: RTCPeerConnection): Promise<ConnectionRouteType> {
  if (!pc || typeof pc.getStats !== 'function') return 'P2P';
  try {
    const stats = await pc.getStats();
    const selectedPair = findSelectedPair(stats);
    if (!selectedPair) return 'P2P';

    const localCand = stats.get(selectedPair.localCandidateId);
    const remoteCand = stats.get(selectedPair.remoteCandidateId);

    if (localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay') {
      return 'TURN';
    }
    if (isLanCandidate(localCand) && isLanCandidate(remoteCand)) {
      return 'LAN';
    }
    return 'P2P';
  } catch {
    return 'P2P';
  }
}
