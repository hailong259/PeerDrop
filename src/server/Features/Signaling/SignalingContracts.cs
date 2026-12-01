using System.Text.Json.Serialization;
using PeerDrop.Server.Features.Sessions;

namespace PeerDrop.Server.Features.Signaling;

public sealed class SdpTypeJsonConverter() : JsonStringEnumConverter<SdpType>(allowIntegerValues: false);

[JsonConverter(typeof(SdpTypeJsonConverter))]
public enum SdpType
{
    [JsonStringEnumMemberName("offer")]
    Offer,

    [JsonStringEnumMemberName("answer")]
    Answer
}

public sealed record Attempt(Guid SessionId, Guid AttemptId, int Generation);
public sealed record SdpEnvelope(Guid SessionId, Guid AttemptId, SdpType Type, string Sdp);
public sealed record IceEnvelope(Guid SessionId, Guid AttemptId, string? Candidate, string? SdpMid, int? SdpMLineIndex);
public sealed record TransferPermit(Guid PermitId, Guid SessionId, Guid SenderId, Guid ReceiverId, Guid TransferId, DateTimeOffset ExpiresAt);
public sealed record BatchOfferPermit(Guid PermitId, Guid SessionId, Guid SenderId, Guid ReceiverId, Guid BatchId, DateTimeOffset ExpiresAt);
public interface IPeerClient
{
    Task JoinRequested(JoinRequestView request, CancellationToken cancellationToken = default);
    Task JoinRequestResolved(Guid requestId, string reason, CancellationToken cancellationToken = default);
    Task SessionChanged(SessionView session, CancellationToken cancellationToken = default);
    Task AttemptStarted(Attempt attempt, CancellationToken cancellationToken = default);
    Task SdpReceived(SdpEnvelope envelope, CancellationToken cancellationToken = default);
    Task IceReceived(IceEnvelope envelope, CancellationToken cancellationToken = default);
    Task FileOfferAuthorized(TransferPermit permit, CancellationToken cancellationToken = default);
    Task BatchOfferAuthorized(BatchOfferPermit permit, CancellationToken cancellationToken = default);
    Task ControlSessionExpired(Guid sessionId, string reason, CancellationToken cancellationToken = default);
    Task UserClosedSession(Guid sessionId, CancellationToken cancellationToken = default);
    Task CredentialInvalidated(string reason, CancellationToken cancellationToken = default);
}
