export type ConnectionRouteType = 'LAN' | 'P2P' | 'TURN';

const LAN_RTT_THRESHOLD_SECONDS = 0.03;

function normalizeAddress(address: unknown): string {
  if (typeof address !== 'string') return '';
  const stripped = address
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
    .toLowerCase();
  return stripped.startsWith('::ffff:') ? stripped.slice(7) : stripped;
}

function isLocalAddress(address: unknown): boolean {
  const ipv4 = normalizeAddress(address);
  if (!ipv4) return false;
  if (ipv4.endsWith('.local')) return true;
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
  return ipv4 === '::1' || /^fe[89ab][0-9a-f]:/.test(ipv4) || /^f[cd][0-9a-f]{2}:/.test(ipv4);
}

function hasExplicitAddress(cand: any): boolean {
  return Boolean(
    normalizeAddress(cand?.address ?? cand?.ip) || normalizeAddress(cand?.relatedAddress)
  );
}

function isDirectLocalCandidate(cand: any): boolean {
  if (!cand || cand.candidateType === 'relay') return false;
  if (cand.candidateType === 'host') return true;
  if (cand.candidateType === 'prflx' || cand.candidateType === 'srflx') {
    return isLocalAddress(cand.address ?? cand.ip) || isLocalAddress(cand.relatedAddress);
  }
  return false;
}

function isLanCandidatePair(localCand: any, remoteCand: any): boolean {
  if (!localCand || !remoteCand) return false;
  if (localCand.candidateType === 'relay' || remoteCand.candidateType === 'relay') return false;
  if (isDirectLocalCandidate(localCand) && isDirectLocalCandidate(remoteCand)) return true;
  if (remoteCand.candidateType === 'host') {
    const remoteAddr = normalizeAddress(remoteCand.address ?? remoteCand.ip);
    if (!remoteAddr || isLocalAddress(remoteAddr)) return true;
  }
  if (
    isDirectLocalCandidate(localCand) &&
    remoteCand.candidateType === 'prflx' &&
    !hasExplicitAddress(remoteCand)
  ) {
    return true;
  }
  if (
    isDirectLocalCandidate(remoteCand) &&
    localCand.candidateType === 'prflx' &&
    !hasExplicitAddress(localCand)
  ) {
    return true;
  }
  return false;
}

function sharesRouterAddress(stats: RTCStatsReport, localCand: any, remoteCand: any): boolean {
  const remoteAddr = normalizeAddress(remoteCand?.address ?? remoteCand?.ip);
  const localPairAddr = normalizeAddress(localCand?.address ?? localCand?.ip);
  if (!remoteAddr) return false;
  if (localPairAddr && localPairAddr === remoteAddr) return true;

  for (const report of stats.values()) {
    if (report.type === 'local-candidate' && report.candidateType !== 'relay') {
      const candidateAddr = normalizeAddress(report.address ?? report.ip);
      if (candidateAddr && candidateAddr === remoteAddr) return true;
    }
  }
  return false;
}

function hasSucceededLanPair(stats: RTCStatsReport): boolean {
  for (const report of stats.values()) {
    if (report.type === 'candidate-pair' && report.state === 'succeeded') {
      const localCand = stats.get(report.localCandidateId);
      const remoteCand = stats.get(report.remoteCandidateId);
      if (isLanCandidatePair(localCand, remoteCand)) return true;
    }
  }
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
    if (
      isLanCandidatePair(localCand, remoteCand) ||
      sharesRouterAddress(stats, localCand, remoteCand) ||
      hasSucceededLanPair(stats)
    ) {
      return 'LAN';
    }
    const rtt = selectedPair.currentRoundTripTime;
    if (
      typeof rtt === 'number' &&
      Number.isFinite(rtt) &&
      rtt >= 0 &&
      rtt <= LAN_RTT_THRESHOLD_SECONDS
    ) {
      if (isDirectLocalCandidate(localCand) || isDirectLocalCandidate(remoteCand) || rtt <= 0.015) {
        return 'LAN';
      }
    }
    return 'P2P';
  } catch {
    return 'P2P';
  }
}
