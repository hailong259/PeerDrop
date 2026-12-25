import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const controls = vi.hoisted(() => ({
  previewImportMode: 'ok' as 'ok' | 'reject' | 'throw-render' | 'pending',
  workspaceImportMode: 'ok' as 'ok' | 'reject' | 'controlled' | 'pending',
  allowWorkspaceResolve: false,
  previewImportAttempts: 0,
  workspaceImportAttempts: 0,
  resolvePendingWorkspace: null as null | (() => void),
  setPreviewMock: vi.fn(),
  hasPreview: true,
  isPaired: true
}));

vi.mock('../features/pairing/session-client', () => ({
  SessionClient: class {
    bootstrap = vi.fn(async () => ({
      actorId: 'owner-1',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      csrfToken: 'csrf-1'
    }));
    currentSession = vi.fn(async () => null);
  }
}));

vi.mock('../features/pairing/signalr-client', () => ({
  SignalingClient: class {
    canSignal = true;
    observedSessionId = '';
    on = vi.fn(() => () => {});
    start = vi.fn(async () => {});
    stop = vi.fn(async () => {});
    observe = vi.fn(async () => {});
    heartbeat = vi.fn(async () => {});
    resetControl = vi.fn(async () => {});
  }
}));

vi.mock('./hooks/usePeerConnection', async () => {
  const { useEffect } = await import('react');
  return {
    usePeerConnection: ({ onPairChange }: { onPairChange: (pair: unknown) => void }) => {
      useEffect(() => {
        if (controls.isPaired) {
          onPairChange({
            actorId: 'owner-1',
            session: {
              sessionId: 'sess-1',
              ownerId: 'owner-1',
              guestId: 'guest-1',
              state: 'paired',
              ownerLabel: 'Owner Peer',
              guestLabel: 'Guest Peer',
              directJoin: false
            }
          });
        }
      }, [onPairChange]);
      return {
        transport: null,
        peerConnection: null,
        hadTransport: false,
        connection: { state: 'connected' },
        routeType: 'P2P',
        cohort: { current: '' },
        currentRoute: { current: 'P2P' },
        controller: { current: null },
        closeConnection: vi.fn(),
        retryPeerConnection: vi.fn(async () => {}),
        sessionChanged: vi.fn()
      };
    }
  };
});

vi.mock('./hooks/useTransferSession', () => ({
  useTransferSession: () => {
    const previewFile = new File(['bad'], 'corrupt.txt', { type: 'text/plain' });
    return {
      canOffer: true,
      dataOpen: true,
      transfer: null,
      progress: null,
      displayProgress: null,
      batchRunning: false,
      fileActive: false,
      peerLabel: 'Guest Peer',
      isPaired: controls.isPaired,
      preview: controls.hasPreview
        ? { file: previewFile, name: 'corrupt.txt', mimeType: 'text/plain' }
        : null,
      setPreview: controls.setPreviewMock,
      workspaceProps: {
        paired: controls.isPaired,
        peerName: 'Guest Peer',
        canOffer: true,
        canSelect: true,
        dataOpen: true,
        canChooseDirectory: false,
        pendingFiles: [],
        onFilesSelected: vi.fn(),
        onRemovePendingFile: vi.fn(),
        onClearPendingFiles: vi.fn(),
        onSendBatch: vi.fn(),
        onSendText: vi.fn(async () => {}),
        lastReceivedText: null,
        snapshot: null,
        progress: null,
        resumeRequest: null,
        unfinishedRecords: [],
        remoteResumeFiles: [],
        isPaused: false,
        onAcceptBatch: vi.fn(),
        onRejectBatch: vi.fn(),
        onPause: vi.fn(),
        onContinue: vi.fn(),
        onCancel: vi.fn(async () => {}),
        onResumeRecord: vi.fn(async () => {}),
        onDiscardRecord: vi.fn(async () => {}),
        onSelectAndResume: vi.fn(async () => {}),
        onRejectResume: vi.fn(async () => {}),
        resumeError: '',
        workspaceError: ''
      },
      clearBeforePeerClose: vi.fn(),
      clearOnUserClose: vi.fn()
    };
  }
}));

vi.mock('../features/connection/DiagnosticsPanel', () => ({
  DiagnosticsPanel: () => <div data-testid="mock-diagnostics" />
}));

describe('App lazy loading & error boundary isolation (DOM)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    controls.previewImportMode = 'ok';
    controls.workspaceImportMode = 'ok';
    controls.allowWorkspaceResolve = false;
    controls.previewImportAttempts = 0;
    controls.workspaceImportAttempts = 0;
    controls.resolvePendingWorkspace = null;
    controls.hasPreview = true;
    controls.isPaired = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function renderApp(locale: 'en' | 'vi' = 'en') {
    vi.doMock('../features/storage/MediaPreviewModal', () => {
      controls.previewImportAttempts++;
      if (controls.previewImportMode === 'reject') {
        return Promise.reject(new Error('Preview chunk failed'));
      }
      return {
        MediaPreviewModal: () => {
          if (controls.previewImportMode === 'throw-render') {
            throw new Error('Malformed preview render');
          }
          return <div data-testid="mock-preview-modal">Preview OK</div>;
        }
      };
    });

    vi.doMock('../features/transfer/TransferWorkspace', () => {
      controls.workspaceImportAttempts++;
      if (
        controls.workspaceImportMode === 'reject' ||
        (controls.workspaceImportMode === 'controlled' && !controls.allowWorkspaceResolve)
      ) {
        return Promise.reject(new Error('Workspace chunk failed'));
      }
      if (controls.workspaceImportMode === 'pending') {
        return new Promise<{ TransferWorkspace: () => null }>(resolve => {
          controls.resolvePendingWorkspace = () =>
            resolve({
              TransferWorkspace: () => null
            });
        });
      }
      return {
        TransferWorkspace: () => <div data-testid="mock-workspace">Workspace OK</div>
      };
    });

    const [{ default: App }, { I18nProvider }, { ErrorBoundary, SectionErrorBoundary }, i18n] =
      await Promise.all([
        import('./App'),
        import('../i18n/I18nContext'),
        import('../shared/ErrorBoundary'),
        import('../i18n')
      ]);
    if (locale !== 'en') {
      await i18n.ensureLocale(locale);
    }
    return render(
      <ErrorBoundary sectionName="app" variant="root">
        <I18nProvider locale={locale}>
          <SectionErrorBoundary sectionName="root" variant="root">
            <App />
          </SectionErrorBoundary>
        </I18nProvider>
      </ErrorBoundary>
    );
  }

  it('isolates MediaPreviewModal render crash without unmounting PairingPanel and closes preview on reset', async () => {
    const user = userEvent.setup();
    controls.previewImportMode = 'throw-render';
    await renderApp();

    const pairingRegion = screen.getByRole('region', { name: 'Device pairing' });
    const peerCard = screen.getByRole('region', { name: 'Direct connection' });

    const previewBoundary = await waitFor(() => {
      const el = document.querySelector('[data-error-boundary="media-preview"]');
      expect(el).not.toBeNull();
      return el!;
    });

    expect(document.querySelector('[data-error-boundary="root"]')).toBeNull();
    expect(screen.getByRole('region', { name: 'Device pairing' })).toBe(pairingRegion);
    expect(screen.getByRole('region', { name: 'Direct connection' })).toBe(peerCard);

    const reloadBtn = previewBoundary.querySelector('button');
    expect(reloadBtn).not.toBeNull();
    await user.click(reloadBtn!);
    expect(controls.setPreviewMock).toHaveBeenCalledWith(null);
  });

  it('isolates MediaPreviewModal chunk import failure without unmounting PairingPanel', async () => {
    controls.previewImportMode = 'reject';
    await renderApp();

    const pairingRegion = screen.getByRole('region', { name: 'Device pairing' });
    await waitFor(() => {
      expect(document.querySelector('[data-error-boundary="media-preview"]')).not.toBeNull();
    });

    expect(document.querySelector('[data-error-boundary="root"]')).toBeNull();
    expect(screen.getByRole('region', { name: 'Device pairing' })).toBe(pairingRegion);
    expect(screen.getByTestId('mock-workspace')).toBeInTheDocument();
  });

  it('retries TransferWorkspace chunk import on Reload section and suggests page reload if retry still fails', async () => {
    const user = userEvent.setup();
    controls.hasPreview = false;
    controls.workspaceImportMode = 'reject';
    await renderApp();

    const pairingRegion = screen.getByRole('region', { name: 'Device pairing' });
    const workspaceBoundary = await waitFor(() => {
      const el = document.querySelector('[data-error-boundary="transfer-workspace"]');
      expect(el).not.toBeNull();
      return el!;
    });

    const beforeRetry = controls.workspaceImportAttempts;
    expect(beforeRetry).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('region', { name: 'Device pairing' })).toBe(pairingRegion);

    // Retry while still rejecting: calls factory again and shows page reload hint
    const reloadBtn = workspaceBoundary.querySelector('button')!;
    await user.click(reloadBtn);

    await waitFor(() => {
      expect(controls.workspaceImportAttempts).toBeGreaterThan(beforeRetry);
    });
    expect(
      await screen.findByText('Still could not load this section. Try reloading the page.')
    ).toBeInTheDocument();
  });

  it('recovers TransferWorkspace when chunk import succeeds on retry', async () => {
    const user = userEvent.setup();
    controls.hasPreview = false;
    controls.workspaceImportMode = 'controlled';
    controls.allowWorkspaceResolve = false;
    await renderApp();

    const workspaceBoundary = await waitFor(() => {
      const el = document.querySelector('[data-error-boundary="transfer-workspace"]');
      expect(el).not.toBeNull();
      return el!;
    });

    const beforeRetry = controls.workspaceImportAttempts;
    controls.allowWorkspaceResolve = true;
    await user.click(workspaceBoundary.querySelector('button')!);

    await waitFor(() => {
      expect(screen.getByTestId('mock-workspace')).toBeInTheDocument();
    });
    expect(controls.workspaceImportAttempts).toBeGreaterThan(beforeRetry);
  });

  it('renders accessible Suspense loading status with i18n text while chunk is pending', async () => {
    controls.hasPreview = false;
    controls.workspaceImportMode = 'pending';
    await renderApp('vi');

    const status = await screen.findByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('Đang tải…');

    await act(async () => {
      controls.resolvePendingWorkspace?.();
    });
  });

  it('does not import TransferWorkspace chunk or render unpaired workspace when unpaired with no unfinished records or errors', async () => {
    controls.hasPreview = false;
    controls.isPaired = false;
    await renderApp('en');

    expect(screen.getByText('Direct File Transfer Workspace')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-workspace')).not.toBeInTheDocument();
    expect(document.querySelector('[data-error-boundary="transfer-workspace"]')).toBeNull();
    expect(controls.workspaceImportAttempts).toBe(0);
  });
});
