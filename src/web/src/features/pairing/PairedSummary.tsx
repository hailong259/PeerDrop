import type { ReactNode } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import type { PairingPhase } from './usePairingState';
import type { SessionView } from './session-types';

interface PairedSummaryProps {
  phase: PairingPhase;
  control: string;
  ready: boolean;
  busy: boolean;
  session: SessionView | null;
  retryInvite: string | null;
  canResetControl: boolean;
  errorNode: ReactNode;
  onRetryInvite: (code: string) => Promise<void>;
  onRetryConnection: () => void;
  onResetControl: () => Promise<void>;
}

export function PairedSummary({
  phase,
  control,
  ready,
  busy,
  session,
  retryInvite,
  canResetControl,
  errorNode,
  onRetryInvite,
  onRetryConnection,
  onResetControl
}: PairedSummaryProps) {
  const { t } = useI18n();

  return (
    <>
      <div className={`status-line${phase === 'paired' ? ' status-line-hidden' : ''}`}>
        <div className="status-badge-wrapper">
          <span className="pair-status-dot" data-state={phase} />
          <span data-testid="pair-status" data-state={phase}>
            {t.pairing.phases[phase]}
          </span>
        </div>
        <small data-testid="control-status" data-state={control} className="control-status-badge">
          <span className={`control-indicator-dot dot-${control}`} />
          {control === 'connected' ? t.pairing.controlConnected : t.pairing.controlDisconnected}
        </small>
      </div>

      {typeof RTCPeerConnection !== 'function' && (
        <p className="notice" data-testid="capability-warning">
          {t.pairing.webrtcUnsupported}
        </p>
      )}

      {errorNode}

      {retryInvite && (
        <button
          type="button"
          disabled={!ready || busy}
          onClick={() => void onRetryInvite(retryInvite)}
        >
          {t.pairing.retryInvite}
        </button>
      )}

      {!ready && (
        <button type="button" className="retry-btn" onClick={onRetryConnection}>
          {t.pairing.retryConnection}
        </button>
      )}

      {!ready && session && (
        <div className="actions">
          <button
            type="button"
            disabled={!canResetControl || busy}
            onClick={() => void onResetControl()}
          >
            {t.pairing.resetControl}
          </button>
          {!canResetControl && <p className="storage-note">{t.pairing.resetControlBusyNote}</p>}
        </div>
      )}
    </>
  );
}
