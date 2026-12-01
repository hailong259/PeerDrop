import { useI18n } from '../../i18n/I18nContext';
import type { JoinRequestView } from './session-types';

interface JoinRequestListProps {
  pending: JoinRequestView | null;
  isOwner: boolean;
  requests: JoinRequestView[];
  ready: boolean;
  busy: boolean;
  onApprove: (request: JoinRequestView) => Promise<void>;
  onReject: (request: JoinRequestView) => Promise<void>;
}

export function JoinRequestList({
  pending,
  isOwner,
  requests,
  ready,
  busy,
  onApprove,
  onReject
}: JoinRequestListProps) {
  const { t } = useI18n();

  return (
    <>
      {pending && (
        <div className="card pending-card">
          <h2>{t.pairing.pendingTitle}</h2>
          <p>
            {t.pairing.pendingDescPrefix}
            <strong data-testid="request-reference">{pending.reference}</strong>
            {t.pairing.pendingDescSuffix}
          </p>
        </div>
      )}

      {isOwner &&
        requests.map(request => (
          <article
            className="card approval-card"
            key={request.requestId}
            data-testid="pending-peer"
          >
            <h3>{request.label || t.pairing.guestFallbackName}</h3>
            <p>
              {t.pairing.requestCodeLabel} <strong>{request.reference}</strong>
            </p>
            <div className="actions">
              <button
                type="button"
                data-testid="approve-peer"
                disabled={!ready || busy}
                onClick={() => void onApprove(request)}
              >
                {t.pairing.approve}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!ready || busy}
                onClick={() => void onReject(request)}
              >
                {t.common.reject}
              </button>
            </div>
          </article>
        ))}
    </>
  );
}
