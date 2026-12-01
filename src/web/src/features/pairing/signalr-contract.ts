export const HubMethods = {
  ObserveSession: 'ObserveSession',
  BeginAttempt: 'BeginAttempt',
  RelaySdp: 'RelaySdp',
  RelayIce: 'RelayIce',
  Heartbeat: 'Heartbeat',
  AuthorizeFileOffer: 'AuthorizeFileOffer',
  AuthorizeBatchOffer: 'AuthorizeBatchOffer'
} as const;

export const HubEvents = {
  JoinRequested: 'JoinRequested',
  JoinRequestResolved: 'JoinRequestResolved',
  SessionChanged: 'SessionChanged',
  AttemptStarted: 'AttemptStarted',
  SdpReceived: 'SdpReceived',
  IceReceived: 'IceReceived',
  FileOfferAuthorized: 'FileOfferAuthorized',
  BatchOfferAuthorized: 'BatchOfferAuthorized',
  ControlSessionExpired: 'ControlSessionExpired',
  UserClosedSession: 'UserClosedSession',
  CredentialInvalidated: 'CredentialInvalidated'
} as const;

export type HubMethodName = (typeof HubMethods)[keyof typeof HubMethods];
export type HubEventName = (typeof HubEvents)[keyof typeof HubEvents];

const DIRECT_CODE_REGEX = /^([A-Z][A-Z0-9_]{2,63})$/;
const HUB_EXCEPTION_CODE_REGEX = /^.*?HubException:\s*([A-Z][A-Z0-9_]{2,63})\s*$/;

export function parseHubErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'SIGNALING_ERROR';
  const message = error.message.trim();
  const exact = DIRECT_CODE_REGEX.exec(message);
  if (exact?.[1]) return exact[1];
  const wrapped = HUB_EXCEPTION_CODE_REGEX.exec(message);
  return wrapped?.[1] ?? 'SIGNALING_ERROR';
}
