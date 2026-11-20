namespace PeerDrop.Server.Features.Sessions;
public sealed record SessionView(Guid SessionId, Guid OwnerId, Guid? GuestId, string State, string OwnerLabel = "", string GuestLabel = "", bool DirectJoin = false);
public sealed record Invitation(string Code, DateTimeOffset ExpiresAt);
public sealed record InvitationReply(string Code, DateTimeOffset ExpiresAt, string Url);
public sealed record CreateSessionReply(SessionView Session, Invitation Invitation);
public sealed record JoinRequestView(Guid RequestId, Guid SessionId, Guid GuestId, string Reference, DateTimeOffset ExpiresAt, string Label = "");
public sealed record JoinOutcome(JoinRequestView? Request, SessionView? PairedSession);
