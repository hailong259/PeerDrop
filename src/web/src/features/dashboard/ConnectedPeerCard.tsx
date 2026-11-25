import {type ReactNode} from 'react';
import type {ConnectionState} from '../connection/connection-types';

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

const stateText: Record<ConnectionState, string> = {
  idle: 'Đang chuẩn bị kết nối',
  negotiating: 'Đang kết nối',
  connected: 'Sẵn sàng',
  recovering: 'Đang khôi phục kết nối',
  failed: 'Không thể kết nối trực tiếp. Hãy kiểm tra mạng rồi thử lại.',
  closed: 'Kết nối đã đóng'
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
  const isRecovering = connectionState === 'recovering';
  const isConnected = connectionState === 'connected';
  const label = peerName || 'Thiết bị đã ghép đôi';

  const statusLabel = isRecovering && reconnectCountdown !== undefined
    ? `Đang chờ kết nối lại... (${reconnectCountdown}s)`
    : isConnected && isTransferring
      ? 'Đang truyền dữ liệu'
      : stateText[connectionState];

  return (
    <section className="card connected-peer-card" aria-label="Kết nối trực tiếp">
      <div className="peer-card-header">
        <div className="peer-avatar" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="3" width="20" height="14" rx="2" ry="2"/>
            <line x1="8" y1="21" x2="16" y2="21"/>
            <line x1="12" y1="17" x2="12" y2="21"/>
          </svg>
        </div>
        <div className="peer-info">
          <h2 data-testid="peer-label">{label}</h2>
          <div className="peer-status-row">
            <span className={`status-dot status-${connectionState}${isConnected && isTransferring ? ' status-transferring' : ''}`} aria-hidden="true" />
            <p
              data-testid="connection-state"
              data-state={connectionState}
              data-reason={stateReason}
              className="peer-status-text"
            >
              {statusLabel}
            </p>
            {isConnected && routeType && (
              <span
                data-testid="route-badge"
                style={{
                  fontSize: '0.75rem',
                  padding: '0.15rem 0.5rem',
                  borderRadius: '0.5rem',
                  fontWeight: 600,
                  marginLeft: '0.4rem',
                  background: routeType === 'LAN' ? '#dcfce7' : routeType === 'P2P' ? '#e0f2fe' : '#fef3c7',
                  color: routeType === 'LAN' ? '#166534' : routeType === 'P2P' ? '#0369a1' : '#92400e'
                }}
              >
                {routeType === 'LAN'
                  ? 'Wi-Fi cùng mạng'
                  : routeType === 'P2P'
                    ? 'Internet P2P'
                    : 'Qua máy chủ trung gian (tối đa 300 MB)'}
              </span>
            )}
          </div>
        </div>
        {onDisconnect && (
          <button
            type="button"
            className="secondary disconnect-btn"
            onClick={onDisconnect}
            aria-label={isOwner ? 'Đóng phiên' : 'Ngắt kết nối với thiết bị'}
          >
            {isOwner ? 'Đóng phiên' : 'Ngắt kết nối'}
          </button>
        )}
      </div>

      {connectionState === 'failed' && (
        <div className="peer-card-error">
          {isOwner && onRetry && (
            <button
              type="button"
              disabled={!canOffer}
              onClick={onRetry}
            >
              Thử lại kết nối trực tiếp
            </button>
          )}
          {children}
        </div>
      )}
    </section>
  );
}
