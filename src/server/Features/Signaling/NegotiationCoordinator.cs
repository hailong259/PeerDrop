using System.Text;
using Microsoft.AspNetCore.SignalR;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Signaling;

public sealed class NegotiationCoordinator(
    IHubContext<PeerHub, IPeerClient> hub,
    ConnectionTracker tracker,
    SessionRegistry sessions,
    SignalingOptions options,
    LimitsOptions limits)
{
    private sealed class Negotiation
    {
        public Attempt? Current;
        public int Generation;
        public int Candidates;
        public bool OfferSent;
        public bool AnswerSent;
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
            slot.OfferSent = false;
            slot.AnswerSent = false;
        }

        sessions.Heartbeat(binding.ActorId, sessionId);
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
            if (envelope.Type == "offer")
            {
                if (binding.ActorId != session.OwnerId)
                    throw new DomainException("OWNER_REQUIRED", 403);
                if (slot.OfferSent)
                    throw new DomainException("SDP_SEQUENCE", 409);
                slot.OfferSent = true;
            }
            else if (envelope.Type == "answer")
            {
                if (binding.ActorId != session.GuestId || !slot.OfferSent || slot.AnswerSent)
                    throw new DomainException("SDP_SEQUENCE", 409);
                slot.AnswerSent = true;
            }
            else
            {
                throw new DomainException("SDP_TYPE", 400);
            }
        }

        await tracker.SendAsync(token => hub.Clients.Client(targetConnectionId).SdpReceived(envelope, token));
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

        await tracker.SendAsync(token => hub.Clients.Client(targetConnectionId).IceReceived(envelope, token));
    }

    public void Remove(Guid sessionId)
    {
        lock (_gate) _negotiations.Remove(sessionId);
    }

    public void PruneExpiredSessions()
    {
        lock (_gate)
        {
            foreach (var id in _negotiations.Keys.ToArray())
            {
                try { sessions.Snapshot(id); }
                catch (DomainException) { _negotiations.Remove(id); }
            }
        }
    }

    private Negotiation Current(Guid sessionId, Guid attemptId) =>
        _negotiations.TryGetValue(sessionId, out var slot) && slot.Current?.AttemptId == attemptId
            ? slot
            : throw new DomainException("STALE_ATTEMPT", 409);
}
