import { useCallback, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { InviteQr } from './InviteQr';
import { JoinByCode } from './JoinByCode';
import { JoinRequestList } from './JoinRequestList';
import { PairedSummary } from './PairedSummary';
import { labelKey, saveDeviceLabel, savedLabel, sessionStoreKey } from './pairing-storage';
import type { SessionClient } from './session-client';
import type { SessionView } from './session-types';
import type { SignalingClient } from './signalr-client';
import { usePairingState } from './usePairingState';

export { labelKey, savedLabel, sessionStoreKey };

interface Props {
  api: SessionClient;
  signaling: SignalingClient;
  deviceLabel?: string;
  onDeviceLabelChange?: (label: string) => void;
  onSessionChange?: (session: SessionView | null, actorId: string, isReconnect?: boolean) => void;
  onUserClose?: () => void;
  onControlReset?: () => void;
  canResetControl?: boolean;
  onRequestCloseRef?: { current: (() => Promise<void>) | null };
}

const JOIN_ERROR_CODES = new Set([
  'INVITATION_INVALID',
  'INVITATION_REFRESHED',
  'SELF_JOIN',
  'QR_INVITATION_INVALID',
  'CAMERA_UNAVAILABLE'
]);

export function PairingPanel({
  api,
  signaling,
  deviceLabel,
  onDeviceLabelChange,
  onSessionChange,
  onUserClose,
  onControlReset,
  canResetControl = true,
  onRequestCloseRef
}: Props) {
  const { t } = useI18n();
  const [internalLabel, setInternalLabel] = useState(savedLabel);
  const label = deviceLabel ?? internalLabel;
  const updateLabel = (value: string) => {
    if (onDeviceLabelChange) {
      onDeviceLabelChange(value);
      return;
    }
    setInternalLabel(value);
    saveDeviceLabel(value);
  };

  const {
    state,
    camera,
    joining,
    setDirectJoin,
    setManualCode,
    setError,
    retryConnection,
    create,
    join,
    openCamera,
    cancelCamera,
    approve,
    reject,
    refresh,
    resetControl
  } = usePairingState({
    api,
    signaling,
    defaultDeviceLabel: t.app.defaultDeviceLabel,
    label,
    onSessionChange,
    onUserClose,
    onControlReset,
    onRequestCloseRef
  });

  const handleQrError = useCallback(() => setError('QR_FAILED'), [setError]);

  const isOwner = state.session?.ownerId === state.actorId;
  const canJoin = state.ready && !state.busy && !state.session && !state.pending;
  const showPairOptions = !state.pending && state.phase !== 'paired';
  const showErrorInJoin = showPairOptions && JOIN_ERROR_CODES.has(state.error);

  const cameraHintMap: Record<'permission' | 'not-found' | 'in-use', string> = {
    permission: t.pairing.cameraHints.permission,
    'not-found': t.pairing.cameraHints.notFound,
    'in-use': t.pairing.cameraHints.inUse
  };
  const cameraHint =
    state.error === 'CAMERA_UNAVAILABLE' &&
    state.cameraErrorReason &&
    state.cameraErrorReason !== 'unavailable'
      ? cameraHintMap[state.cameraErrorReason]
      : '';

  const errorMessage = state.error ? (
    <p role="alert" className="error" data-error-code={state.error}>
      {t.pairing.errors[state.error] ?? t.pairing.requestFallbackError}
      {cameraHint ? <span className="error-detail"> {cameraHint}</span> : null}
    </p>
  ) : null;

  return (
    <section className="pairing" aria-label={t.pairing.regionAria}>
      <PairedSummary
        phase={state.phase}
        control={state.control}
        ready={state.ready}
        busy={state.busy}
        session={state.session}
        retryInvite={state.retryInvite}
        canResetControl={canResetControl}
        errorNode={!showErrorInJoin ? errorMessage : null}
        onRetryInvite={join}
        onRetryConnection={retryConnection}
        onResetControl={resetControl}
      />

      {showPairOptions && (
        <div className="pair-options">
          <InviteQr
            invitation={state.invitation}
            isOwner={isOwner}
            ready={state.ready}
            busy={state.busy}
            scanning={state.scanning}
            directJoin={state.directJoin}
            onDirectJoinChange={setDirectJoin}
            onCreate={create}
            onRefresh={refresh}
            onQrError={handleQrError}
          />
          <JoinByCode
            label={label}
            manualCode={state.manualCode}
            canJoin={canJoin}
            scanPhase={state.scanPhase}
            invalidQrWarning={state.invalidQrWarning}
            joining={joining}
            cameraRef={camera}
            errorNode={showErrorInJoin ? errorMessage : null}
            onLabelChange={updateLabel}
            onManualCodeChange={setManualCode}
            onJoin={join}
            onOpenCamera={openCamera}
            onCancelCamera={cancelCamera}
          />
        </div>
      )}

      <JoinRequestList
        pending={state.pending}
        isOwner={isOwner}
        requests={state.requests}
        ready={state.ready}
        busy={state.busy}
        onApprove={approve}
        onReject={reject}
      />
    </section>
  );
}
