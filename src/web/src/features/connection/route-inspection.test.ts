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
    const stats = new Map<string, Record<string, unknown>>([
      [
        'pair1',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          localCandidateId: 'c1',
          remoteCandidateId: 'c2'
        }
      ],
      ['c1', { candidateType: 'relay' }],
      ['c2', { candidateType: 'host' }]
    ]);
    const mockPc = { getStats: async () => stats } as unknown as RTCPeerConnection;
    expect(await inspectConnectionRoute(mockPc)).toBe('TURN');
  });

  it('inspectConnectionRoute_prefers_transport_selectedCandidatePairId_over_earlier_succeeded_pairs', async () => {
    const stats = new Map<string, Record<string, unknown>>([
      [
        'stalePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: false,
          localCandidateId: 'srflx1',
          remoteCandidateId: 'hostRemote'
        }
      ],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'hostLocal',
          remoteCandidateId: 'hostRemote'
        }
      ],
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      ['srflx1', { candidateType: 'srflx', address: '203.0.113.10' }],
      ['hostLocal', { candidateType: 'host', address: '192.168.1.10' }],
      ['hostRemote', { candidateType: 'host', address: '192.168.1.25' }]
    ]);
    const mockPc = { getStats: async () => stats } as unknown as RTCPeerConnection;
    expect(await inspectConnectionRoute(mockPc)).toBe('LAN');
  });

  it('inspectConnectionRoute_prefers_nominated_pair_when_transport_stat_is_absent', async () => {
    const stats = new Map<string, Record<string, unknown>>([
      [
        'candidatePair1',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: false,
          localCandidateId: 'prflxPublic',
          remoteCandidateId: 'hostRemote'
        }
      ],
      [
        'candidatePair2',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'hostLocal',
          remoteCandidateId: 'hostRemote'
        }
      ],
      ['prflxPublic', { candidateType: 'prflx', address: '203.0.113.10' }],
      ['hostLocal', { candidateType: 'host', address: '192.168.1.10' }],
      ['hostRemote', { candidateType: 'host', address: '192.168.1.25' }]
    ]);
    const mockPc = { getStats: async () => stats } as unknown as RTCPeerConnection;
    expect(await inspectConnectionRoute(mockPc)).toBe('LAN');
  });

  it('inspectConnectionRoute_detects_LAN_when_prflx_uses_private_lan_or_link_local_address', async () => {
    for (const [remoteType, remoteAddr] of [
      ['prflx', '192.168.1.25'],
      ['prflx', '10.0.0.42'],
      ['prflx', '172.16.5.9'],
      ['prflx', 'fe80::1a2b:3c4d'],
      ['prflx', '[fe80::1%wlan0]'],
      ['prflx', '::ffff:192.168.1.25'],
      ['prflx', 'fd12:3456::1'],
      ['prflx', 'abc123.local']
    ] as const) {
      const stats = new Map<string, Record<string, unknown>>([
        ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
        [
          'activePair',
          {
            type: 'candidate-pair',
            state: 'succeeded',
            nominated: true,
            localCandidateId: 'local1',
            remoteCandidateId: 'remote1'
          }
        ],
        ['local1', { candidateType: 'host', address: 'def456.local' }],
        ['remote1', { candidateType: remoteType, address: remoteAddr }]
      ]);
      const mockPc = { getStats: async () => stats } as unknown as RTCPeerConnection;
      expect(await inspectConnectionRoute(mockPc)).toBe('LAN');
    }
  });

  it('inspectConnectionRoute_keeps_P2P_when_prflx_or_srflx_uses_public_address', async () => {
    for (const candidateType of ['prflx', 'srflx'] as const) {
      const stats = new Map<string, Record<string, unknown>>([
        ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
        [
          'activePair',
          {
            type: 'candidate-pair',
            state: 'succeeded',
            nominated: true,
            localCandidateId: 'local1',
            remoteCandidateId: 'remote1'
          }
        ],
        ['local1', { candidateType: 'host', address: '192.168.1.10' }],
        ['remote1', { candidateType, address: '203.0.113.10' }]
      ]);
      const mockPc = { getStats: async () => stats } as unknown as RTCPeerConnection;
      expect(await inspectConnectionRoute(mockPc)).toBe('P2P');
    }
  });

  it('inspectConnectionRoute_detects_TURN_even_if_relay_uses_local_ip', async () => {
    const stats = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'local1',
          remoteCandidateId: 'remote1'
        }
      ],
      ['local1', { candidateType: 'relay', address: '127.0.0.1' }],
      ['remote1', { candidateType: 'host', address: '192.168.1.25' }]
    ]);
    const mockPc = { getStats: async () => stats } as unknown as RTCPeerConnection;
    expect(await inspectConnectionRoute(mockPc)).toBe('TURN');
  });

  it('inspectConnectionRoute_detects_LAN_when_peers_share_same_router_public_ip', async () => {
    const hostToSrflxSameNat = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'localHost',
          remoteCandidateId: 'remoteSrflx'
        }
      ],
      ['localHost', { type: 'local-candidate', candidateType: 'host', address: '192.168.1.10' }],
      ['localSrflx', { type: 'local-candidate', candidateType: 'srflx', address: '113.161.10.5' }],
      ['remoteSrflx', { type: 'remote-candidate', candidateType: 'srflx', address: '113.161.10.5' }]
    ]);
    expect(
      await inspectConnectionRoute({
        getStats: async () => hostToSrflxSameNat
      } as unknown as RTCPeerConnection)
    ).toBe('LAN');

    const srflxHairpin = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'localSrflx',
          remoteCandidateId: 'remoteSrflx'
        }
      ],
      ['localSrflx', { type: 'local-candidate', candidateType: 'srflx', address: '113.161.10.5' }],
      ['remoteSrflx', { type: 'remote-candidate', candidateType: 'srflx', address: '113.161.10.5' }]
    ]);
    expect(
      await inspectConnectionRoute({
        getStats: async () => srflxHairpin
      } as unknown as RTCPeerConnection)
    ).toBe('LAN');
  });

  it('inspectConnectionRoute_detects_LAN_when_prflx_uses_local_relatedAddress_or_omits_address_with_host', async () => {
    const localRelated = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'local1',
          remoteCandidateId: 'remote1'
        }
      ],
      ['local1', { type: 'local-candidate', candidateType: 'host', address: 'abc.local' }],
      [
        'remote1',
        {
          type: 'remote-candidate',
          candidateType: 'prflx',
          address: '113.161.10.5',
          relatedAddress: '192.168.1.25'
        }
      ]
    ]);
    expect(
      await inspectConnectionRoute({
        getStats: async () => localRelated
      } as unknown as RTCPeerConnection)
    ).toBe('LAN');

    const maskedPrflx = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'local1',
          remoteCandidateId: 'remote1'
        }
      ],
      ['local1', { type: 'local-candidate', candidateType: 'host' }],
      ['remote1', { type: 'remote-candidate', candidateType: 'prflx' }]
    ]);
    expect(
      await inspectConnectionRoute({
        getStats: async () => maskedPrflx
      } as unknown as RTCPeerConnection)
    ).toBe('LAN');

    const srflxToLocalHost = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'local1',
          remoteCandidateId: 'remote1'
        }
      ],
      ['local1', { type: 'local-candidate', candidateType: 'srflx', address: '113.161.10.5' }],
      ['remote1', { type: 'remote-candidate', candidateType: 'host', address: 'abc.local' }]
    ]);
    expect(
      await inspectConnectionRoute({
        getStats: async () => srflxToLocalHost
      } as unknown as RTCPeerConnection)
    ).toBe('LAN');
  });

  it('inspectConnectionRoute_reports_P2P_when_selected_pair_is_srflx_even_if_another_lan_pair_succeeded', async () => {
    const stats = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'srflxPair' }],
      [
        'srflxPair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'localSrflx',
          remoteCandidateId: 'remoteSrflx'
        }
      ],
      [
        'hostPair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: false,
          localCandidateId: 'localHost',
          remoteCandidateId: 'remoteHost'
        }
      ],
      ['localSrflx', { type: 'local-candidate', candidateType: 'srflx', address: '203.0.113.10' }],
      [
        'remoteSrflx',
        { type: 'remote-candidate', candidateType: 'srflx', address: '198.51.100.20' }
      ],
      ['localHost', { type: 'local-candidate', candidateType: 'host', address: 'abc.local' }],
      ['remoteHost', { type: 'remote-candidate', candidateType: 'host', address: 'def.local' }]
    ]);
    expect(
      await inspectConnectionRoute({ getStats: async () => stats } as unknown as RTCPeerConnection)
    ).toBe('P2P');
  });

  it('inspectConnectionRoute_uses_low_lan_rtt_as_signal_without_false_positive_on_wan_rtt', async () => {
    const lowRttStats = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'local1',
          remoteCandidateId: 'remote1',
          currentRoundTripTime: 0.008
        }
      ],
      ['local1', { type: 'local-candidate', candidateType: 'host', address: '192.168.1.10' }],
      ['remote1', { type: 'remote-candidate', candidateType: 'srflx', address: '198.51.100.20' }]
    ]);
    expect(
      await inspectConnectionRoute({
        getStats: async () => lowRttStats
      } as unknown as RTCPeerConnection)
    ).toBe('LAN');

    const wanRttStats = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'local1',
          remoteCandidateId: 'remote1',
          currentRoundTripTime: 0.065
        }
      ],
      ['local1', { type: 'local-candidate', candidateType: 'host', address: '192.168.1.10' }],
      ['remote1', { type: 'remote-candidate', candidateType: 'srflx', address: '198.51.100.20' }]
    ]);
    expect(
      await inspectConnectionRoute({
        getStats: async () => wanRttStats
      } as unknown as RTCPeerConnection)
    ).toBe('P2P');
  });

  it('inspectConnectionRoute_keeps_P2P_for_public_srflx_pair_even_when_rtt_is_under_15ms', async () => {
    const stats = new Map<string, Record<string, unknown>>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'activePair' }],
      [
        'activePair',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'local1',
          remoteCandidateId: 'remote1',
          currentRoundTripTime: 0.008
        }
      ],
      ['local1', { type: 'local-candidate', candidateType: 'srflx', address: '203.0.113.10' }],
      ['remote1', { type: 'remote-candidate', candidateType: 'srflx', address: '198.51.100.20' }]
    ]);
    expect(
      await inspectConnectionRoute({ getStats: async () => stats } as unknown as RTCPeerConnection)
    ).toBe('P2P');
  });
});
