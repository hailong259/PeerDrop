import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nContext';
import { createTransferMetrics } from '../transfer/transfer-metrics';
import type { TransferController } from '../transfer/transfer-controller';
import type { TransferMetrics } from '../transfer/transfer-types';
import { DiagnosticsPanel } from './DiagnosticsPanel';

function fakeTransfer(overrides: Partial<TransferMetrics>): TransferController {
  return {
    metrics: { ...createTransferMetrics(), ...overrides }
  } as unknown as TransferController;
}

function openPanel(): void {
  const details = document.querySelector('details') as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event('toggle'));
}

/** Exact export contract, matching tests/e2e/connection.spec.ts. */
const exportedKeys = [
  'bytesQueued',
  'bytesReceived',
  'connectionDurationMs',
  'connectionState',
  'durableOffset',
  'engineBufferBytes',
  'iceState',
  'localCandidateType',
  'outstandingBytes',
  'protocol',
  'remoteCandidateType',
  'rttSeconds',
  'scopeViolation',
  'stage',
  'stageDurationMs',
  'storageWriteMs',
  'totalBytes'
].sort();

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

describe('DiagnosticsPanel transfer timing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const timedTransfer = () =>
    fakeTransfer({
      transferStartedAt: 1000,
      transferEndedAt: 3000,
      transferredBytes: 2 * 1024 * 1024,
      sourceReadMs: 1500,
      sendWaitMs: 400,
      storageWriteMs: 700
    });

  it('renders throughput, elapsed time and only the stages with recorded time', async () => {
    render(
      <I18nProvider locale="en">
        <DiagnosticsPanel pc={null} transfer={timedTransfer()} progress={null} />
      </I18nProvider>
    );
    openPanel();

    const section = await screen.findByTestId('transfer-timing');
    const valueOf = (label: string) =>
      within(section).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;

    expect(valueOf('Speed')).toBe('1 MB/s');
    expect(valueOf('Elapsed')).toBe('2.0s (2 MB)');
    expect(valueOf('Reading source file')).toBe('1.5s');
    expect(valueOf('Waiting to send')).toBe('0.4s');
    expect(within(section).queryByText('Hashing blocks')).toBeNull();
    expect(within(section).queryByText('Receiver commit')).toBeNull();
  });

  it('omits the timing section before data flow starts', async () => {
    render(
      <I18nProvider locale="en">
        <DiagnosticsPanel pc={relayPc()} transfer={fakeTransfer({})} progress={null} allowTurn />
      </I18nProvider>
    );
    openPanel();

    // Candidate types come from the same poll that reads timing, so the poll has completed.
    await waitFor(() =>
      expect(screen.getByTestId('candidate-types').textContent).toContain('relay')
    );
    expect(screen.queryByTestId('transfer-timing')).toBeNull();
    expect(screen.queryByText('Transfer timing')).toBeNull();
  });

  it('keeps the exported diagnostics keys unchanged and free of timing fields', async () => {
    let href = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      href = this.href;
    });
    render(
      <I18nProvider locale="en">
        <DiagnosticsPanel pc={relayPc()} transfer={timedTransfer()} progress={null} allowTurn />
      </I18nProvider>
    );
    openPanel();
    await screen.findByTestId('transfer-timing');

    fireEvent.click(screen.getByRole('button', { name: 'Download diagnostics' }));
    await waitFor(() => expect(href).not.toBe(''));

    const prefix = 'data:application/json;charset=utf-8,';
    expect(href.startsWith(prefix)).toBe(true);
    const exported = JSON.parse(decodeURIComponent(href.slice(prefix.length))) as Record<
      string,
      unknown
    >;
    expect(Object.keys(exported).sort()).toEqual(exportedKeys);
    // The export keeps its fixed null storage write time; transfer timings never leak into it.
    expect(exported.storageWriteMs).toBeNull();
  });
});
