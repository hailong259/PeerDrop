using System.Text.Json.Serialization;

namespace PeerDrop.Server.Features.Sessions;

[JsonConverter(typeof(JsonStringEnumConverter<SessionState>))]
public enum SessionState
{
    [JsonStringEnumMemberName("inviting")]
    Inviting,

    [JsonStringEnumMemberName("paired")]
    Paired
}

public sealed record SessionView(Guid SessionId, Guid OwnerId, Guid? GuestId, SessionState State, string OwnerLabel = "", string GuestLabel = "", bool DirectJoin = false);
public sealed record Invitation(string Code, DateTimeOffset ExpiresAt);
public sealed record InvitationReply(string Code, DateTimeOffset ExpiresAt, string Url);
public sealed record CreateSessionReply(SessionView Session, Invitation Invitation);
public sealed record JoinRequestView(Guid RequestId, Guid SessionId, Guid GuestId, string Reference, DateTimeOffset ExpiresAt, string Label = "");
public sealed record JoinOutcome(JoinRequestView? Request, SessionView? PairedSession);
