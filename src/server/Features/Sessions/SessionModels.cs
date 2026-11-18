namespace PeerDrop.Server.Features.Sessions;
public sealed record SessionView(Guid SessionId, Guid OwnerId, Guid? GuestId, string State);
public sealed record Invitation(string Code, DateTimeOffset ExpiresAt);
public sealed record CreateSessionReply(SessionView Session, Invitation Invitation);
public sealed record JoinRequestView(Guid RequestId, Guid SessionId, Guid GuestId, string Reference, DateTimeOffset ExpiresAt, string Label = "");
