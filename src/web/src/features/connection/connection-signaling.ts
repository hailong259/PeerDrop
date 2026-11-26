import type { ConnectionSignaling } from './connection-types';
// Used only by the isolated test build to drop the native candidate boundary.
export function candidateFaultBoundary(source: ConnectionSignaling): ConnectionSignaling {
  return {
    get canSignal() {
      return source.canSignal;
    },
    on: source.on.bind(source),
    beginAttempt: source.beginAttempt.bind(source),
    relayIce: async () => {},
    relaySdp: envelope =>
      source.relaySdp({
        ...envelope,
        sdp: envelope.sdp
          .split(/\r?\n/)
          .filter(line => !/^a=(candidate:|end-of-candidates|remote-candidates:)/i.test(line))
          .join('\r\n')
      })
  };
}
