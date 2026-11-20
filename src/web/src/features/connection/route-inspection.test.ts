import { describe, it, expect } from 'vitest';
import { inspectConnectionRoute } from './route-inspection';
import { directIceServers } from './connection-policy';

describe('route-inspection & ICE policy', () => {
  it('directIceServers_permits_turn_when_allowTurn_true', () => {
    const servers = [{ urls: ['turn:relay.peerdrop.io:3478'], username: 'usr', credential: 'pwd' }];
    expect(() => directIceServers(servers, false)).toThrow('STUN_ONLY');
    expect(directIceServers(servers, true)).toEqual(servers);
  });

  it('inspectConnectionRoute_detects_relay_candidate', async () => {
    const stats = new Map<string, any>([
      ['pair1', { type: 'candidate-pair', state: 'succeeded', localCandidateId: 'c1', remoteCandidateId: 'c2' }],
      ['c1', { candidateType: 'relay' }],
      ['c2', { candidateType: 'host' }]
    ]);
    const mockPc = { getStats: async () => stats } as unknown as RTCPeerConnection;
    expect(await inspectConnectionRoute(mockPc)).toBe('TURN');
  });
});
