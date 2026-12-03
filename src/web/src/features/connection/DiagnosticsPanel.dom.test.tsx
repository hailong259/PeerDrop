import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import { DiagnosticsPanel } from './DiagnosticsPanel';

function relayPc(): RTCPeerConnection {
  const stats = new Map<string, Record<string, unknown>>([
    ['t', { type: 'transport', selectedCandidatePairId: 'p1' }],
    [
      'p1',
      {
        type: 'candidate-pair',
        state: 'succeeded',
        localCandidateId: 'l1',
        remoteCandidateId: 'r1'
      }
    ],
    ['l1', { type: 'local-candidate', candidateType: 'relay', protocol: 'udp' }],
    ['r1', { type: 'remote-candidate', candidateType: 'srflx', protocol: 'udp' }]
  ]);
  return {
    connectionState: 'connected',
    iceConnectionState: 'completed',
    getStats: vi.fn(async () => stats)
  } as unknown as RTCPeerConnection;
}

describe('DiagnosticsPanel allowTurn alert suppression', () => {
  it('shows scopeViolation alert by default and suppresses it when allowTurn is true', async () => {
    const pc = relayPc();
    const { rerender } = render(
      <I18nProvider locale="en">
        <DiagnosticsPanel pc={pc} transfer={null} progress={null} />
      </I18nProvider>
    );

    const details = document.querySelector('details') as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event('toggle'));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());

    rerender(
      <I18nProvider locale="en">
        <DiagnosticsPanel pc={pc} transfer={null} progress={null} allowTurn />
      </I18nProvider>
    );

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
