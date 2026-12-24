import { type ReactNode } from 'react';
import { useI18n } from '../../i18n/I18nContext';
import { formatBytes } from '../transfer/progress';
import { RELAY_MAX_BYTES } from '../transfer/transfer-types';
import type { ConnectionState } from './connection-types';

interface Props {
  peerName?: string;
  connectionState: ConnectionState;
  stateReason?: string;
  reconnectCountdown?: number;
  isTransferring?: boolean;
  isOwner?: boolean;
  canOffer?: boolean;
  routeType?: 'LAN' | 'P2P' | 'TURN';
  onDisconnect?: () => void;
  onRetry?: () => void;
  children?: ReactNode;
}

const routeBadgeClass: Record<'LAN' | 'P2P' | 'TURN', string> = {
  LAN: 'route-badge route-badge-lan',
  P2P: 'route-badge route-badge-p2p',
  TURN: 'route-badge route-badge-turn'
};

export function ConnectedPeerCard({
  peerName,
  connectionState,
  stateReason,
  reconnectCountdown,
  isTransferring,
  isOwner,
  canOffer,
  routeType,
  onDisconnect,
  onRetry,
  children
}: Props) {
  const { t, format, locale } = useI18n();
  const isRecovering = connectionState === 'recovering';
  const isConnected = connectionState === 'connected';
  const label = peerName || t.connection.defaultPeerName;

  const statusLabel =
    isRecovering && reconnectCountdown !== undefined
      ? format(t.connection.recoveringCountdown, { seconds: reconnectCountdown })
      : isConnected && isTransferring
        ? t.connection.transferring
        : t.connection.states[connectionState];

  return (
    <section className="card connected-peer-card" aria-label={t.connection.cardAria}>
      <div className="peer-card-header">
        <div className="peer-avatar" aria-hidden="true">
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
            <line x1="8" y1="21" x2="16" y2="21" />
            <line x1="12" y1="17" x2="12" y2="21" />
          </svg>
        </div>
        <div className="peer-info">
          <h2 data-testid="peer-label">{label}</h2>
          <div className="peer-status-row">
            <span
              className={`status-dot status-${connectionState}${isConnected && isTransferring ? ' status-transferring' : ''}`}
              aria-hidden="true"
            />
            <p
              data-testid="connection-state"
              data-state={connectionState}
              data-reason={stateReason}
              className="peer-status-text"
            >
              {statusLabel}
            </p>
            {isConnected && routeType && (
              <span data-testid="route-badge" className={routeBadgeClass[routeType]}>
                {t.connection.routes[routeType]}
              </span>
            )}
          </div>
        </div>
        {onDisconnect && (
          <button
            type="button"
            className="secondary disconnect-btn"
            onClick={onDisconnect}
            aria-label={isOwner ? t.connection.closeSession : t.connection.disconnectAria}
          >
            {isOwner ? t.connection.closeSession : t.connection.disconnect}
          </button>
        )}
      </div>

      {routeType === 'TURN' && isTransferring && (
        <p data-testid="turn-relay-notice" role="note" className="notice turn-relay-notice">
          {format(t.connection.turnRelayNotice, {
            limit: formatBytes(RELAY_MAX_BYTES, locale)
          })}
        </p>
      )}

      {connectionState === 'failed' && (
        <div className="peer-card-error">
          {onRetry && (
            <button type="button" disabled={!canOffer} onClick={onRetry}>
              {t.connection.retryDirect}
            </button>
          )}
          {children}
        </div>
      )}
    </section>
  );
}
