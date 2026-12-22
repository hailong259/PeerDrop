using System.Text;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Signaling;

public sealed partial class NegotiationCoordinator
{
    private readonly IHubContext<PeerHub, IPeerClient> hub;
    private readonly ConnectionTracker tracker;
    private readonly SessionRegistry sessions;
    private readonly SignalingOptions options;
    private readonly LimitsOptions limits;
    private readonly ILogger logger;
    private readonly PeerDropMetrics? metrics;

    [LoggerMessage(Level = LogLevel.Debug, Message = "Pruned expired signaling negotiation slot for SessionId={SessionId}")]
    private static partial void LogPrunedNegotiation(ILogger logger, Guid sessionId);

    [ActivatorUtilitiesConstructor]
    public NegotiationCoordinator(
        IHubContext<PeerHub, IPeerClient> hub,
        ConnectionTracker tracker,
        SessionRegistry sessions,
        IOptions<SignalingOptions> signalingOptions,
        IOptions<LimitsOptions> limitsOptions,
        ILogger<NegotiationCoordinator> logger,
        PeerDropMetrics? metrics = null)
        : this(hub, tracker, sessions, signalingOptions.Value, limitsOptions.Value, (ILogger)logger, metrics)
    {
    }

    public NegotiationCoordinator(
        IHubContext<PeerHub, IPeerClient> hub,
        ConnectionTracker tracker,
        SessionRegistry sessions,
        SignalingOptions options,
        LimitsOptions limits,
        ILogger? logger = null,
        PeerDropMetrics? metrics = null)
    {
        this.hub = hub;
        this.tracker = tracker;
        this.sessions = sessions;
        this.options = options;
        this.limits = limits;
        this.logger = logger ?? NullLogger.Instance;
        this.metrics = metrics;
    }
    private enum SdpState { None, Sending, Sent }

    private sealed class Negotiation
    {
        public Attempt? Current;
        public int Generation;
        public int Candidates;
        public SdpState OfferState;
        public SdpState AnswerState;
    }

    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, Negotiation> _negotiations = [];

    public async Task<Attempt> BeginAttemptAsync(HubCallerContext context, Guid sessionId)
    {
        var binding = tracker.Guard(context);
        var session = sessions.RequirePaired(binding.ActorId, sessionId);
        if (session.OwnerId != binding.ActorId)
            throw new DomainException("OWNER_REQUIRED", 403);

        var targetConnectionId = tracker.GetOnlineConnectionId(session.GuestId!.Value);

        Attempt attempt;
        lock (_gate)
        {
            if (!_negotiations.TryGetValue(sessionId, out var slot))
            {
                if (_negotiations.Count >= limits.MaxNegotiations)
                    throw new DomainException("ATTEMPT_CAPACITY", 429);
                _negotiations.Add(sessionId, slot = new());
            }

            if (slot.Generation == int.MaxValue)
                throw new DomainException("ATTEMPT_EXHAUSTED", 429);

            attempt = new(sessionId, Guid.NewGuid(), ++slot.Generation);
            slot.Current = attempt;
            slot.Candidates = 0;
            slot.OfferState = SdpState.None;
            slot.AnswerState = SdpState.None;
        }

        sessions.Heartbeat(binding.ActorId, sessionId);
        metrics?.RecordSignalingAttempt();
        await tracker.SendAsync(token => hub.Clients.Client(targetConnectionId).AttemptStarted(attempt, token));
        return attempt;
    }

    public async Task RelaySdpAsync(HubCallerContext context, SdpEnvelope envelope)
    {
        var binding = tracker.Guard(context);
        var session = sessions.RequirePaired(binding.ActorId, envelope.SessionId);

        if (envelope.Sdp is null || Encoding.UTF8.GetByteCount(envelope.Sdp) > options.MaxSdpBytes)
            throw new DomainException("SDP_TOO_LARGE", 400);

        var targetActorId = binding.ActorId == session.OwnerId ? session.GuestId!.Value : session.OwnerId;
        var targetConnectionId = tracker.GetOnlineConnectionId(targetActorId);

        lock (_gate)
        {
            var slot = Current(envelope.SessionId, envelope.AttemptId);
            if (envelope.Type == SdpType.Offer)
            {
                if (binding.ActorId != session.OwnerId)
                    throw new DomainException("OWNER_REQUIRED", 403);
                if (slot.OfferState != SdpState.None)
                    throw new DomainException("SDP_SEQUENCE", 409);
                slot.OfferState = SdpState.Sending;
            }
            else if (envelope.Type == SdpType.Answer)
            {
                if (binding.ActorId != session.GuestId || slot.OfferState == SdpState.None || slot.AnswerState != SdpState.None)
                    throw new DomainException("SDP_SEQUENCE", 409);
                slot.AnswerState = SdpState.Sending;
            }
            else
            {
                throw new DomainException("SDP_TYPE", 400);
            }
        }

        try
        {
            await tracker.SendAsync(token => hub.Clients.Client(targetConnectionId).SdpReceived(envelope, token));
            lock (_gate)
            {
                if (_negotiations.TryGetValue(envelope.SessionId, out var slot) && slot.Current?.AttemptId == envelope.AttemptId)
                {
                    if (envelope.Type == SdpType.Offer && slot.OfferState == SdpState.Sending)
                        slot.OfferState = SdpState.Sent;
                    else if (envelope.Type == SdpType.Answer && slot.AnswerState == SdpState.Sending)
                        slot.AnswerState = SdpState.Sent;
                }
            }
        }
        catch
        {
            lock (_gate)
            {
                if (_negotiations.TryGetValue(envelope.SessionId, out var slot) && slot.Current?.AttemptId == envelope.AttemptId)
                {
                    if (envelope.Type == SdpType.Offer && slot.OfferState == SdpState.Sending)
                        slot.OfferState = SdpState.None;
                    else if (envelope.Type == SdpType.Answer && slot.AnswerState == SdpState.Sending)
                        slot.AnswerState = SdpState.None;
                }
            }
            throw;
        }
    }

    public async Task RelayIceAsync(HubCallerContext context, IceEnvelope envelope)
    {
        var binding = tracker.Guard(context);
        var session = sessions.RequirePaired(binding.ActorId, envelope.SessionId);

        if ((envelope.Candidate is not null && Encoding.UTF8.GetByteCount(envelope.Candidate) > options.MaxCandidateBytes)
            || envelope.SdpMid?.Length > 256
            || envelope.SdpMLineIndex is < 0 or > 65535)
        {
            throw new DomainException("CANDIDATE_TOO_LARGE", 400);
        }

        var targetActorId = binding.ActorId == session.OwnerId ? session.GuestId!.Value : session.OwnerId;
        var targetConnectionId = tracker.GetOnlineConnectionId(targetActorId);

        lock (_gate)
        {
            var slot = Current(envelope.SessionId, envelope.AttemptId);
            if (!string.IsNullOrEmpty(envelope.Candidate))
            {
                if (slot.Candidates >= options.MaxCandidates)
                    throw new DomainException("CANDIDATE_BUDGET", 429);
                slot.Candidates++;
            }
        }

        await tracker.EnqueueOrderedAsync(
            targetActorId,
            targetConnectionId,
            token => hub.Clients.Client(targetConnectionId).IceReceived(envelope, token));
    }

    public void Remove(Guid sessionId)
    {
        lock (_gate) _negotiations.Remove(sessionId);
    }

    public void PruneExpiredSessions()
    {
        Guid[] keys;
        lock (_gate) keys = [.. _negotiations.Keys];

        foreach (var id in keys)
        {
            if (!sessions.TryGetSnapshot(id, out _))
            {
                bool removed;
                lock (_gate) removed = _negotiations.Remove(id);
                if (removed) LogPrunedNegotiation(logger, id);
            }
        }
    }

    private Negotiation Current(Guid sessionId, Guid attemptId) =>
        _negotiations.TryGetValue(sessionId, out var slot) && slot.Current?.AttemptId == attemptId
            ? slot
            : throw new DomainException("STALE_ATTEMPT", 409);
}
