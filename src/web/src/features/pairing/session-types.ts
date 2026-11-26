export interface ActorReply {
  actorId: string;
  expiresAt: string;
  csrfToken: string;
}
export interface SessionView {
  sessionId: string;
  ownerId: string;
  guestId: string | null;
  state: 'inviting' | 'paired';
  ownerLabel?: string;
  guestLabel?: string;
  directJoin?: boolean;
}
export interface Invitation {
  code: string;
  expiresAt: string;
  url: string;
}
export interface CreateSessionReply {
  session: SessionView;
  invitation: Invitation;
}
export interface JoinRequestView {
  requestId: string;
  sessionId: string;
  guestId: string;
  reference: string;
  expiresAt: string;
  label?: string;
}
export interface Attempt {
  sessionId: string;
  attemptId: string;
  generation: number;
}
export interface SdpEnvelope {
  sessionId: string;
  attemptId: string;
  type: 'offer' | 'answer';
  sdp: string;
}
export interface IceEnvelope {
  sessionId: string;
  attemptId: string;
  candidate: string | null;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}
export interface TransferPermit {
  permitId: string;
  sessionId: string;
  senderId: string;
  receiverId: string;
  transferId: string;
  expiresAt: string;
}
export interface BatchOfferPermit {
  permitId: string;
  sessionId: string;
  senderId: string;
  receiverId: string;
  batchId: string;
  expiresAt: string;
}
