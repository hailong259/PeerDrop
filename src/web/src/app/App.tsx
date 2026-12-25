import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ConnectedPeerCard } from '../features/connection/ConnectedPeerCard';
import { InAppBrowserBanner } from '../features/device/InAppBrowserBanner';
import { labelKey, PairingPanel, savedLabel } from '../features/pairing/PairingPanel';
import { SessionClient } from '../features/pairing/session-client';
import { SignalingClient } from '../features/pairing/signalr-client';
import { useI18n } from '../i18n/I18nContext';
import { SectionErrorBoundary, SuspenseFallback } from '../shared/ErrorBoundary';
import { lazyWithRetry } from '../shared/lazyWithRetry';
import '../styles/app.css';
import '../styles/theme.css';
import { AppHeader } from './AppHeader';
import { StandbyZone } from './StandbyZone';
import { useInstallPrompt } from './hooks/useInstallPrompt';
import { usePeerConnection, type PairState } from './hooks/usePeerConnection';
import { useTheme } from './hooks/useTheme';
import { useTransferSession } from './hooks/useTransferSession';

const DiagnosticsPanel = lazyWithRetry(() =>
  import('../features/connection/DiagnosticsPanel').then(m => ({ default: m.DiagnosticsPanel }))
);
const MediaPreviewModal = lazyWithRetry(() =>
  import('../features/storage/MediaPreviewModal').then(m => ({ default: m.MediaPreviewModal }))
);
const TransferWorkspace = lazyWithRetry(() =>
  import('../features/transfer/TransferWorkspace').then(m => ({ default: m.TransferWorkspace }))
);

export default function App() {
  const { t } = useI18n();
  const [services] = useState(() => {
    const api = new SessionClient();
    return { api, signaling: new SignalingClient(api) };
  });
  const [pair, setPair] = useState<PairState | null>(null);
  const [canSignal, setCanSignal] = useState(false);
  const [deviceLabel, setDeviceLabel] = useState(savedLabel);
  const { themePref, cycleTheme } = useTheme();
  const { canInstall, promptInstall } = useInstallPrompt();
  const closeSessionRef = useRef<(() => Promise<void>) | null>(null);
  const beforePeerCloseRef = useRef<(cancelActive: boolean) => void>(() => {});
  const keepaliveTimeoutRef = useRef<() => void>(() => {});
  const probeChannelRef = useRef<() => Promise<boolean>>(async () => false);
  const isTransferringRef = useRef(false);
  const hasInterruptedTransferRef = useRef(false);

  useEffect(() => {
    const update = () => setCanSignal(services.signaling.canSignal);
    const off = [
      services.signaling.on('ConnectionState', update),
      services.signaling.on('ControlSessionExpired', update),
      services.signaling.on('CredentialInvalidated', update)
    ];
    update();
    return () => off.forEach(fn => fn());
  }, [services]);

  const peer = usePeerConnection({
    api: services.api,
    signaling: services.signaling,
    pair,
    canOffer: canSignal,
    onPairChange: setPair,
    onBeforeClose: cancelActive => beforePeerCloseRef.current(cancelActive),
    probeChannel: () => probeChannelRef.current(),
    isTransferring: () => isTransferringRef.current,
    hasInterruptedTransfer: () => hasInterruptedTransferRef.current
  });

  const transferSession = useTransferSession({
    signaling: services.signaling,
    pair,
    transport: peer.transport,
    hadTransport: peer.hadTransport,
    connectionState: peer.connection.state,
    cohortRef: peer.cohort,
    currentRouteRef: peer.currentRoute,
    maxMessageBytes: () => peer.controller.current?.peerConnection?.sctp?.maxMessageSize ?? 0,
    onKeepaliveTimeout: () => keepaliveTimeoutRef.current()
  });

  useEffect(() => {
    beforePeerCloseRef.current = transferSession.clearBeforePeerClose;
    keepaliveTimeoutRef.current = peer.handleKeepaliveTimeout;
    probeChannelRef.current = () =>
      transferSession.transfer?.probeLiveness?.() ?? Promise.resolve(false);
    isTransferringRef.current = transferSession.batchRunning || transferSession.fileActive;
    hasInterruptedTransferRef.current = transferSession.hasInterruptedTransfer;
  }, [
    transferSession.clearBeforePeerClose,
    transferSession.transfer,
    transferSession.batchRunning,
    transferSession.fileActive,
    transferSession.hasInterruptedTransfer,
    peer.handleKeepaliveTimeout
  ]);

  const closePeerConnection = peer.closeConnection;
  const clearOnUserClose = transferSession.clearOnUserClose;
  const handleUserClose = useCallback(() => {
    clearOnUserClose();
    closePeerConnection(true);
  }, [clearOnUserClose, closePeerConnection]);
  const handleDisconnect = useCallback(() => {
    if (closeSessionRef.current) {
      void closeSessionRef.current().catch(() => {});
    } else {
      handleUserClose();
    }
  }, [handleUserClose]);

  const handleDeviceLabelChange = useCallback((nextName: string) => {
    const clean = nextName.slice(0, 64);
    setDeviceLabel(clean);
    try {
      localStorage.setItem(labelKey, clean);
    } catch {
      // ignore storage errors
    }
  }, []);

  const isPaired = transferSession.isPaired;
  // TransferWorkspace returns null when unpaired without unfinished records or errors;
  // gating mount here avoids fetching the lazy TransferWorkspace chunk unnecessarily on initial load.
  const showUnpairedWorkspace =
    !isPaired &&
    (transferSession.workspaceProps.unfinishedRecords.length > 0 ||
      Boolean(
        transferSession.workspaceProps.resumeError || transferSession.workspaceProps.workspaceError
      ));
  const workspaceNode = (
    <SectionErrorBoundary sectionName="transfer-workspace">
      <Suspense fallback={<SuspenseFallback />}>
        <TransferWorkspace {...transferSession.workspaceProps} />
      </Suspense>
    </SectionErrorBoundary>
  );

  return (
    <main>
      <InAppBrowserBanner />
      <AppHeader
        deviceLabel={deviceLabel}
        onSaveDeviceLabel={handleDeviceLabelChange}
        canInstall={canInstall}
        onInstallApp={() => {
          void promptInstall();
        }}
        themePref={themePref}
        onCycleTheme={cycleTheme}
      />
      {showUnpairedWorkspace && workspaceNode}
      <SectionErrorBoundary sectionName="pairing-panel">
        <PairingPanel
          {...services}
          deviceLabel={deviceLabel}
          onDeviceLabelChange={handleDeviceLabelChange}
          onSessionChange={peer.sessionChanged}
          onUserClose={handleUserClose}
          onControlReset={() => setPair(null)}
          canResetControl={
            (!transferSession.fileActive && !transferSession.batchRunning) ||
            !transferSession.dataOpen
          }
          onRequestCloseRef={closeSessionRef}
        />
      </SectionErrorBoundary>
      {isPaired && pair ? (
        <>
          <ConnectedPeerCard
            peerName={transferSession.peerLabel}
            connectionState={peer.connection.state}
            stateReason={peer.connection.reason}
            isTransferring={transferSession.batchRunning || transferSession.fileActive}
            isOwner={pair.actorId === pair.session.ownerId}
            canOffer={transferSession.canOffer}
            routeType={peer.routeType}
            onDisconnect={handleDisconnect}
            onRetry={() => {
              void peer.retryPeerConnection();
            }}
          >
            <SectionErrorBoundary sectionName="diagnostics-panel">
              <Suspense fallback={<SuspenseFallback inline />}>
                <DiagnosticsPanel
                  pc={peer.peerConnection}
                  transfer={transferSession.transfer}
                  progress={transferSession.displayProgress}
                  allowTurn={peer.turnConfigured}
                />
              </Suspense>
            </SectionErrorBoundary>
          </ConnectedPeerCard>
          {workspaceNode}
        </>
      ) : (
        <StandbyZone />
      )}
      {transferSession.preview && (
        <SectionErrorBoundary
          sectionName="media-preview"
          onReset={() => transferSession.setPreview(null)}
        >
          <Suspense fallback={<SuspenseFallback />}>
            <MediaPreviewModal
              file={transferSession.preview.file}
              fileName={transferSession.preview.name}
              mimeType={transferSession.preview.mimeType}
              onClose={() => transferSession.setPreview(null)}
            />
          </Suspense>
        </SectionErrorBoundary>
      )}
      <footer>
        <span>{t.app.footerNotice}</span>
        {isPaired && (
          <SectionErrorBoundary sectionName="footer-diagnostics" variant="inline">
            <Suspense fallback={<SuspenseFallback inline />}>
              <DiagnosticsPanel
                pc={peer.peerConnection}
                transfer={transferSession.transfer}
                progress={transferSession.displayProgress}
                allowTurn={peer.turnConfigured}
                summaryLabel={t.app.footerDiagnosticsLabel}
                className="footer-diagnostics"
              />
            </Suspense>
          </SectionErrorBoundary>
        )}
      </footer>
    </main>
  );
}
