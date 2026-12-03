import { it, expect, vi } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { I18nProvider } from '../../i18n/I18nContext';
import { readConnectionDiagnostics, redactDiagnostics } from './diagnostics';
import { DiagnosticsPanel } from './DiagnosticsPanel';
function pc(rows: Record<string, unknown>[]) {
  return {
    connectionState: 'connected',
    iceConnectionState: 'completed',
    getStats: vi.fn(
      async () =>
        new Map(
          rows.map((row, index) => [typeof row.id === 'string' ? row.id : String(index), row])
        )
    )
  } as unknown as RTCPeerConnection;
}
it('missing_stats_fields_are_displayed_as_unknown', async () => {
  expect(await readConnectionDiagnostics(pc([]))).toEqual({
    connectionState: 'connected',
    iceState: 'completed',
    localCandidateType: null,
    remoteCandidateType: null,
    protocol: null,
    rttSeconds: null,
    scopeViolation: false
  });
  const connection = pc([]);
  vi.mocked(connection.getStats).mockRejectedValue(new Error('closed'));
  expect((await readConnectionDiagnostics(connection)).rttSeconds).toBeNull();
});
it('selected_transport_pair_is_used_without_exposing_candidate_addresses', async () => {
  const result = await readConnectionDiagnostics(
    pc([
      { id: 'transport', type: 'transport', selectedCandidatePairId: 'selected' },
      {
        id: 'wrong',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        localCandidateId: 'relay',
        remoteCandidateId: 'relay',
        currentRoundTripTime: 9
      },
      {
        id: 'selected',
        type: 'candidate-pair',
        localCandidateId: 'local',
        remoteCandidateId: 'remote',
        currentRoundTripTime: 0.125
      },
      {
        id: 'local',
        type: 'local-candidate',
        candidateType: 'host',
        protocol: 'udp',
        address: 'secret local address',
        port: 49152
      },
      {
        id: 'remote',
        type: 'remote-candidate',
        candidateType: 'srflx',
        protocol: 'udp',
        address: 'secret remote address'
      },
      { id: 'relay', candidateType: 'relay' }
    ])
  );
  expect(result).toEqual({
    connectionState: 'connected',
    iceState: 'completed',
    localCandidateType: 'host',
    remoteCandidateType: 'srflx',
    protocol: 'udp',
    rttSeconds: 0.125,
    scopeViolation: false
  });
});
it('relay_candidate_is_flagged_as_scope_violation', async () => {
  const result = await readConnectionDiagnostics(
    pc([
      {
        id: 'pair',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        localCandidateId: 'local',
        remoteCandidateId: 'remote'
      },
      { id: 'local', candidateType: 'relay' },
      { id: 'remote', candidateType: 'host' }
    ])
  );
  expect(result.scopeViolation).toBe(true);
});
it('relay_candidate_is_not_scope_violation_when_allowTurn_is_true', async () => {
  const result = await readConnectionDiagnostics(
    pc([
      {
        id: 'pair',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        localCandidateId: 'local',
        remoteCandidateId: 'remote'
      },
      { id: 'local', candidateType: 'relay' },
      { id: 'remote', candidateType: 'host' }
    ]),
    true
  );
  expect(result.scopeViolation).toBe(false);
});
it('diagnostic_export_excludes_credentials_codes_sdp_ice_and_filenames', () => {
  expect(
    redactDiagnostics({
      rttSeconds: 0.1,
      code: 'K7M4P',
      cookie: 'secret',
      credential: 'secret',
      sdp: 'secret',
      candidate: 'secret',
      filename: 'secret.bin',
      fullFileSha256: 'secret',
      sessionId: 'secret',
      nested: { bytesReceived: 100 }
    })
  ).toEqual({ rttSeconds: 0.1 });
  expect(
    redactDiagnostics({
      stage: 'verified',
      bytesReceived: 100,
      durableOffset: 50,
      totalBytes: 100,
      engineBufferBytes: 1024,
      outstandingBytes: 20,
      storageWriteMs: 1,
      scopeViolation: false
    })
  ).toEqual({
    stage: 'verified',
    bytesReceived: 100,
    durableOffset: 50,
    totalBytes: 100,
    engineBufferBytes: 1024,
    outstandingBytes: 20,
    storageWriteMs: 1,
    scopeViolation: false
  });
});
it('invalid_scalars_and_getters_cannot_smuggle_sensitive_values', () => {
  const value = {
    connectionState: 'secret-file-name',
    localCandidateType: 'sdp',
    protocol: 'credential',
    stage: 'secret',
    rttSeconds: Infinity,
    bytesReceived: -1,
    get bytesQueued() {
      throw new Error('must not invoke');
    }
  };
  expect(redactDiagnostics(value)).toEqual({});
  expect(redactDiagnostics(null)).toEqual({});
});
it('diagnostics_panel_renders_default_error_summary_and_custom_footer_summary_without_nesting', () => {
  const defaultHtml = renderToString(
    React.createElement(
      I18nProvider,
      { locale: 'en' },
      React.createElement(DiagnosticsPanel, { pc: null, transfer: null, progress: null })
    )
  );
  expect(defaultHtml).toContain('class="connection-diagnostics"');
  expect(defaultHtml).toContain('<summary>Error details</summary>');

  const footerHtml = renderToString(
    React.createElement(
      I18nProvider,
      { locale: 'en' },
      React.createElement(DiagnosticsPanel, {
        pc: null,
        transfer: null,
        progress: null,
        summaryLabel: 'Connection details',
        className: 'footer-diagnostics'
      })
    )
  );
  expect(footerHtml).toContain('class="connection-diagnostics footer-diagnostics"');
  expect(footerHtml).toContain('<summary>Connection details</summary>');
  expect(footerHtml).not.toContain('Error details');
});
