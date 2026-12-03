import { transferStages } from '../transfer/protocol-types';
export interface ConnectionDiagnostics {
  localCandidateType: string | null;
  remoteCandidateType: string | null;
  protocol: string | null;
  rttSeconds: number | null;
  connectionState: string;
  iceState: string;
  scopeViolation: boolean;
}
const candidateTypes = ['host', 'srflx', 'prflx', 'relay'],
  protocols = ['udp', 'tcp'];
const connectionStates = [
    'new',
    'connecting',
    'connected',
    'disconnected',
    'failed',
    'closed',
    'unknown'
  ],
  iceStates = [
    'new',
    'checking',
    'connected',
    'completed',
    'disconnected',
    'failed',
    'closed',
    'unknown'
  ];
const choice = (value: unknown, values: readonly string[]) =>
  typeof value === 'string' && values.includes(value) ? value : null;
const nonnegative = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
export async function readConnectionDiagnostics(
  pc: RTCPeerConnection,
  allowTurn = false
): Promise<ConnectionDiagnostics> {
  const result: ConnectionDiagnostics = {
    connectionState: choice(pc.connectionState, connectionStates) ?? 'unknown',
    iceState: choice(pc.iceConnectionState, iceStates) ?? 'unknown',
    localCandidateType: null,
    remoteCandidateType: null,
    protocol: null,
    rttSeconds: null,
    scopeViolation: false
  };
  try {
    const stats = await pc.getStats();
    let pairId: string | undefined, fallback: Record<string, unknown> | undefined;
    stats.forEach(row => {
      if (row.type === 'transport' && typeof row.selectedCandidatePairId === 'string')
        pairId = row.selectedCandidatePairId;
      if (row.type === 'candidate-pair' && row.state === 'succeeded' && row.nominated === true)
        fallback = row;
    });
    const pair = pairId ? stats.get(pairId) : fallback;
    if (!pair) return result;
    const local =
        typeof pair.localCandidateId === 'string' ? stats.get(pair.localCandidateId) : undefined,
      remote =
        typeof pair.remoteCandidateId === 'string' ? stats.get(pair.remoteCandidateId) : undefined;
    result.localCandidateType = choice(local?.candidateType, candidateTypes);
    result.remoteCandidateType = choice(remote?.candidateType, candidateTypes);
    result.protocol = choice(local?.protocol, protocols) ?? choice(remote?.protocol, protocols);
    result.rttSeconds = nonnegative(pair.currentRoundTripTime) ? pair.currentRoundTripTime : null;
    result.scopeViolation =
      !allowTurn &&
      (result.localCandidateType === 'relay' || result.remoteCandidateType === 'relay');
  } catch {
    /* Missing/closed stats remain unknown; never export a raw RTC report. */
  }
  return result;
}
const numeric = [
  'rttSeconds',
  'bytesQueued',
  'bytesReceived',
  'durableOffset',
  'totalBytes',
  'engineBufferBytes',
  'outstandingBytes',
  'storageWriteMs',
  'stageDurationMs',
  'connectionDurationMs'
];
const enums: Record<string, readonly string[]> = {
  connectionState: connectionStates,
  iceState: iceStates,
  localCandidateType: candidateTypes,
  remoteCandidateType: candidateTypes,
  protocol: protocols,
  stage: transferStages
};
export function redactDiagnostics(value: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!value || typeof value !== 'object') return result;
  // Read only own data properties, never arbitrary accessors or nested objects.
  for (const key of [...numeric, ...Object.keys(enums), 'scopeViolation']) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) continue;
    const item: unknown = descriptor.value;
    if (numeric.includes(key)) {
      if (item === null || nonnegative(item)) result[key] = item;
    } else if (key === 'scopeViolation') {
      if (typeof item === 'boolean') result[key] = item;
    } else {
      const allowed = enums[key];
      if (allowed && (item === null || choice(item, allowed))) result[key] = item;
    }
  }
  return result;
}
