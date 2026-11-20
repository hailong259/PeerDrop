export type ConnectionRouteType = 'LAN' | 'P2P' | 'TURN';

export async function inspectConnectionRoute(pc: RTCPeerConnection): Promise<ConnectionRouteType> {
  if (!pc || typeof pc.getStats !== 'function') return 'P2P';
  try {
    const stats = await pc.getStats();
    let selectedPair: any = null;
    for (const report of stats.values()) {
      if (
        report.type === 'candidate-pair' &&
        (report.state === 'succeeded' || report.selected || report.nominated)
      ) {
        selectedPair = report;
        break;
      }
    }
    if (!selectedPair) {
      for (const report of stats.values()) {
        if (report.type === 'candidate-pair') {
          selectedPair = report;
          break;
        }
      }
    }
    if (!selectedPair) return 'P2P';

    const localCand = stats.get(selectedPair.localCandidateId);
    const remoteCand = stats.get(selectedPair.remoteCandidateId);

    if (localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay') {
      return 'TURN';
    }
    if (localCand?.candidateType === 'host' && remoteCand?.candidateType === 'host') {
      return 'LAN';
    }
    return 'P2P';
  } catch {
    return 'P2P';
  }
}
