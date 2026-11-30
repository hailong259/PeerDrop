import { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectedPeerCard } from '../features/connection/ConnectedPeerCard';
import { DiagnosticsPanel } from '../features/connection/DiagnosticsPanel';
import { InAppBrowserBanner } from '../features/device/InAppBrowserBanner';
import { labelKey, PairingPanel, savedLabel } from '../features/pairing/PairingPanel';
import { SessionClient } from '../features/pairing/session-client';
import { SignalingClient } from '../features/pairing/signalr-client';
import { MediaPreviewModal } from '../features/storage/MediaPreviewModal';
import { TransferWorkspace } from '../features/transfer/TransferWorkspace';
import { useI18n } from '../i18n/I18nContext';
import { SectionErrorBoundary } from '../shared/ErrorBoundary';
import '../styles/app.css';
import '../styles/theme.css';
import { AppHeader } from './AppHeader';
import { StandbyZone } from './StandbyZone';
import { useInstallPrompt } from './hooks/useInstallPrompt';
import { usePeerConnection, type PairState } from './hooks/usePeerConnection';
import { useTheme } from './hooks/useTheme';
import { useTransferSession } from './hooks/useTransferSession';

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
    onBeforeClose: cancelActive => beforePeerCloseRef.current(cancelActive)
  });

  const transferSession = useTransferSession({
    signaling: services.signaling,
    pair,
    transport: peer.transport,
    hadTransport: peer.hadTransport,
    connectionState: peer.connection.state,
    cohortRef: peer.cohort,
    currentRouteRef: peer.currentRoute,
    maxMessageBytes: () => peer.controller.current?.peerConnection?.sctp?.maxMessageSize ?? 0
  });

  useEffect(() => {
    beforePeerCloseRef.current = transferSession.clearBeforePeerClose;
  }, [transferSession.clearBeforePeerClose]);

  const closePeerConnection = peer.closeConnection;
  const handleDisconnect = useCallback(() => {
    if (closeSessionRef.current) {
      void closeSessionRef.current().catch(() => {});
    } else {
      closePeerConnection(true);
    }
  }, [closePeerConnection]);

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
  const workspaceNode = (
    <SectionErrorBoundary sectionName="transfer-workspace">
      <TransferWorkspace {...transferSession.workspaceProps} />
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
      {!isPaired && workspaceNode}
      <SectionErrorBoundary sectionName="pairing-panel">
        <PairingPanel
          {...services}
          deviceLabel={deviceLabel}
          onDeviceLabelChange={handleDeviceLabelChange}
          onSessionChange={peer.sessionChanged}
          onUserClose={() => peer.closeConnection(true)}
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
              <DiagnosticsPanel
                pc={peer.controller.current?.peerConnection ?? null}
                transfer={transferSession.transfer}
                progress={transferSession.displayProgress}
              />
            </SectionErrorBoundary>
          </ConnectedPeerCard>
          {workspaceNode}
        </>
      ) : (
        <StandbyZone />
      )}
      {transferSession.preview && (
        <MediaPreviewModal
          file={transferSession.preview.file}
          fileName={transferSession.preview.name}
          mimeType={transferSession.preview.mimeType}
          onClose={() => transferSession.setPreview(null)}
        />
      )}
      <footer>
        <span>{t.app.footerNotice}</span>
        {isPaired && (
          <SectionErrorBoundary sectionName="footer-diagnostics" variant="inline">
            <DiagnosticsPanel
              pc={peer.controller.current?.peerConnection ?? null}
              transfer={transferSession.transfer}
              progress={transferSession.displayProgress}
              summaryLabel={t.app.footerDiagnosticsLabel}
              className="footer-diagnostics"
            />
          </SectionErrorBoundary>
        )}
      </footer>
    </main>
  );
}
