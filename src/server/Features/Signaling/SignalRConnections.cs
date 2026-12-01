using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Signaling;

public sealed class SignalRConnections
{
    private readonly ConnectionTracker _tracker;
    private readonly NegotiationCoordinator _negotiations;
    private readonly PermitIssuer _permits;

    public SignalRConnections(
        ConnectionTracker tracker,
        NegotiationCoordinator negotiations,
        PermitIssuer permits)
    {
        _tracker = tracker;
        _negotiations = negotiations;
        _permits = permits;
    }

    public SignalRConnections(
        IHubContext<PeerHub, IPeerClient> hub,
        ActorRegistry actors,
        SessionRegistry sessions,
        TimeProvider clock,
        SignalingOptions options,
        LimitsOptions limits,
        ILogger<SignalRConnections> logger)
    {
        _tracker = new ConnectionTracker(hub, actors, sessions, clock, options, limits, logger);
        _negotiations = new NegotiationCoordinator(hub, _tracker, sessions, options, limits, logger);
        _permits = new PermitIssuer(hub, _tracker, sessions, clock, options, logger);
    }

    public SignalRConnections(
        IHubContext<PeerHub, IPeerClient> hub,
        ActorRegistry actors,
        SessionRegistry sessions,
        TimeProvider clock,
        SignalingOptions options,
        ILogger<SignalRConnections> logger)
        : this(hub, actors, sessions, clock, options, new LimitsOptions(), logger)
    {
    }

    public Task RegisterAsync(HubCallerContext context) => _tracker.RegisterAsync(context);
    public void Unbind(Guid actorId, string connectionId) => _tracker.Unbind(actorId, connectionId);
    public Task ObserveAsync(HubCallerContext context, Guid sessionId) => _tracker.ObserveAsync(context, sessionId);
    public void Heartbeat(HubCallerContext context, Guid sessionId) => _tracker.Heartbeat(context, sessionId);
    public Task<Attempt> BeginAttemptAsync(HubCallerContext context, Guid sessionId) => _negotiations.BeginAttemptAsync(context, sessionId);
    public Task RelaySdpAsync(HubCallerContext context, SdpEnvelope envelope) => _negotiations.RelaySdpAsync(context, envelope);
    public Task RelayIceAsync(HubCallerContext context, IceEnvelope envelope) => _negotiations.RelayIceAsync(context, envelope);
    public Task<TransferPermit> AuthorizeFileOfferAsync(HubCallerContext context, Guid sessionId, Guid transferId) => _permits.AuthorizeFileOfferAsync(context, sessionId, transferId);
    public Task<BatchOfferPermit> AuthorizeBatchOfferAsync(HubCallerContext context, Guid sessionId, Guid batchId) => _permits.AuthorizeBatchOfferAsync(context, sessionId, batchId);
    public Task NotifyJoinAsync(JoinRequestView request) => _tracker.NotifyJoinAsync(request);
    public Task NotifySessionAsync(SessionView session) => _tracker.NotifySessionAsync(session);
    public Task NotifyRequestResolvedAsync(JoinRequestView request, string reason) => _tracker.NotifyRequestResolvedAsync(request, reason);

    public async Task NotifyClosedAsync(SessionView session)
    {
        var targets = _tracker.DetachClosedSession(session);
        _negotiations.Remove(session.SessionId);
        await _tracker.NotifyClosedTargetsAsync(session.SessionId, targets);
    }

    public Task InvalidateAsync(Guid actorId, Guid credentialId, string reason) =>
        _tracker.InvalidateAsync(actorId, credentialId, reason);

    public async Task SweepAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            await _tracker.SweepBindingsAsync(_negotiations.Remove, cancellationToken);
        }
        finally
        {
            _negotiations.PruneExpiredSessions();
        }
    }

    public object GetDiagnostics() => _tracker.GetDiagnostics();
}
