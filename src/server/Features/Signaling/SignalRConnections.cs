using System.Text;
using Microsoft.AspNetCore.SignalR;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Signaling;

public sealed class SignalRConnections(IHubContext<PeerHub, IPeerClient> hub, ActorRegistry actors,
    SessionRegistry sessions, TimeProvider clock, SignalingOptions options, ILogger<SignalRConnections> logger)
{
    private sealed class Binding(Guid actorId, Guid credentialId, HubCallerContext context)
    {
        public Guid ActorId = actorId;
        public Guid CredentialId = credentialId;
        public HubCallerContext Context = context;
        public HashSet<Guid> Observed = [];
        public Queue<DateTimeOffset> Calls = [];
    }
    private sealed class Negotiation
    {
        public Attempt? Current;
        public int Generation;
        public int Candidates;
        public bool OfferSent;
        public bool AnswerSent;
        public Queue<DateTimeOffset> Begins = [];
    }
    private readonly object gate = new();
    private readonly Dictionary<Guid, Binding> bindings = [];
    private readonly Dictionary<Guid, Negotiation> negotiations = [];

    public async Task RegisterAsync(HubCallerContext context)
    {
        var actorId = ActorAuthentication.ActorId(context.User!);
        var credentialId = ActorAuthentication.CredentialId(context.User!);
        Binding? previous;
        lock (gate)
        {
            if (!actors.IsCurrent(actorId, credentialId)) throw new HubException("UNAUTHENTICATED");
            bindings.TryGetValue(actorId, out previous);
            if (bindings.Count >= 100 && previous is null) throw new HubException("CONNECTION_CAPACITY");
            bindings[actorId] = new(actorId, credentialId, context);
        }
        if (previous is not null)
        {
            try { await TryNotify(token => hub.Clients.Client(previous.Context.ConnectionId).CredentialInvalidated("CONNECTION_REPLACED", token)); }
            finally { previous.Context.Abort(); }
        }
    }

    public void Unbind(Guid actorId, string connectionId)
    {
        lock (gate) if (bindings.TryGetValue(actorId, out var binding) && binding.Context.ConnectionId == connectionId) bindings.Remove(actorId);
    }

    private Binding Guard(HubCallerContext context)
    {
        var actorId = ActorAuthentication.ActorId(context.User!);
        if (!bindings.TryGetValue(actorId, out var binding) || binding.Context.ConnectionId != context.ConnectionId
            || !actors.IsCurrent(actorId, binding.CredentialId)) throw new DomainException("UNAUTHENTICATED", 401);
        Trim(binding.Calls);
        if (binding.Calls.Count >= options.MaxCallsPerMinute) throw new DomainException("SIGNALING_RATE_LIMITED", 429);
        binding.Calls.Enqueue(clock.GetUtcNow());
        return binding;
    }

    private Binding Online(Guid actorId)
    {
        if (!bindings.TryGetValue(actorId, out var binding) || binding.Context.ConnectionAborted.IsCancellationRequested
            || !actors.IsCurrent(actorId, binding.CredentialId)) throw new DomainException("PEER_OFFLINE", 409);
        return binding;
    }

    public async Task ObserveAsync(HubCallerContext context, Guid sessionId)
    {
        Binding binding; SessionView session; JoinRequestView[] pending; string? otherConnectionId = null;
        lock (gate)
        {
            binding = Guard(context); session = sessions.RequireMember(binding.ActorId, sessionId);
            binding.Observed.Add(sessionId);
            sessions.Heartbeat(binding.ActorId, sessionId);
            pending = session.OwnerId == binding.ActorId ? sessions.PendingForOwner(binding.ActorId, sessionId) : [];
            if (session.State == "paired")
            {
                var otherActorId = session.OwnerId == binding.ActorId ? session.GuestId!.Value : session.OwnerId;
                if (bindings.TryGetValue(otherActorId, out var otherBinding) && otherBinding.Observed.Contains(sessionId))
                {
                    otherConnectionId = otherBinding.Context.ConnectionId;
                }
            }
        }
        await TryNotify(token => hub.Clients.Client(context.ConnectionId).SessionChanged(session, token));
        if (otherConnectionId is not null)
        {
            await TryNotify(token => hub.Clients.Client(otherConnectionId).SessionChanged(session, token));
        }
        foreach (var request in pending) await TryNotify(token => hub.Clients.Client(context.ConnectionId).JoinRequested(request, token));
    }

    public void Heartbeat(HubCallerContext context, Guid sessionId)
    {
        lock (gate) { var binding = Guard(context); sessions.Heartbeat(binding.ActorId, sessionId); }
    }

    public async Task<Attempt> BeginAttemptAsync(HubCallerContext context, Guid sessionId)
    {
        Attempt attempt; string other;
        lock (gate)
        {
            var binding = Guard(context); var session = sessions.RequirePaired(binding.ActorId, sessionId);
            if (session.OwnerId != binding.ActorId) throw new DomainException("OWNER_REQUIRED", 403);
            other = Online(session.GuestId!.Value).Context.ConnectionId;
            if (!negotiations.TryGetValue(sessionId, out var slot))
            {
                if (negotiations.Count >= 100) throw new DomainException("ATTEMPT_CAPACITY", 429);
                negotiations.Add(sessionId, slot = new());
            }
            Trim(slot.Begins);
            if (slot.Begins.Count >= 3 || slot.Generation == int.MaxValue) throw new DomainException("ATTEMPT_RATE_LIMITED", 429);
            slot.Begins.Enqueue(clock.GetUtcNow());
            attempt = new(sessionId, Guid.NewGuid(), ++slot.Generation);
            slot.Current = attempt; slot.Candidates = 0; slot.OfferSent = false; slot.AnswerSent = false;
            sessions.Heartbeat(binding.ActorId, sessionId);
        }
        await Send(token => hub.Clients.Client(other).AttemptStarted(attempt, token));
        return attempt;
    }

    private Negotiation Current(Guid sessionId, Guid attemptId) => negotiations.TryGetValue(sessionId, out var slot)
        && slot.Current?.AttemptId == attemptId ? slot : throw new DomainException("STALE_ATTEMPT", 409);

    public async Task RelaySdpAsync(HubCallerContext context, SdpEnvelope envelope)
    {
        string target;
        lock (gate)
        {
            var binding = Guard(context); var session = sessions.RequirePaired(binding.ActorId, envelope.SessionId);
            var slot = Current(envelope.SessionId, envelope.AttemptId);
            if (envelope.Sdp is null || Encoding.UTF8.GetByteCount(envelope.Sdp) > options.MaxSdpBytes) throw new DomainException("SDP_TOO_LARGE", 400);
            if (envelope.Type == "offer")
            {
                if (binding.ActorId != session.OwnerId) throw new DomainException("OWNER_REQUIRED", 403);
                if (slot.OfferSent) throw new DomainException("SDP_SEQUENCE", 409);
            }
            else if (envelope.Type == "answer")
            {
                if (binding.ActorId != session.GuestId || !slot.OfferSent || slot.AnswerSent) throw new DomainException("SDP_SEQUENCE", 409);
            }
            else throw new DomainException("SDP_TYPE", 400);
            target = Online(binding.ActorId == session.OwnerId ? session.GuestId!.Value : session.OwnerId).Context.ConnectionId;
            if (envelope.Type == "offer") slot.OfferSent = true; else slot.AnswerSent = true;
        }
        await Send(token => hub.Clients.Client(target).SdpReceived(envelope, token));
    }

    public async Task RelayIceAsync(HubCallerContext context, IceEnvelope envelope)
    {
        string target;
        lock (gate)
        {
            var binding = Guard(context); var session = sessions.RequirePaired(binding.ActorId, envelope.SessionId);
            var slot = Current(envelope.SessionId, envelope.AttemptId);
            if ((envelope.Candidate is not null && Encoding.UTF8.GetByteCount(envelope.Candidate) > options.MaxCandidateBytes)
                || envelope.SdpMid?.Length > 256 || envelope.SdpMLineIndex is < 0 or > 65535) throw new DomainException("CANDIDATE_TOO_LARGE", 400);
            if (!string.IsNullOrEmpty(envelope.Candidate) && slot.Candidates >= options.MaxCandidates) throw new DomainException("CANDIDATE_BUDGET", 429);
            target = Online(binding.ActorId == session.OwnerId ? session.GuestId!.Value : session.OwnerId).Context.ConnectionId;
            if (!string.IsNullOrEmpty(envelope.Candidate)) slot.Candidates++;
        }
        await Send(token => hub.Clients.Client(target).IceReceived(envelope, token));
    }

    public async Task<TransferPermit> AuthorizeFileOfferAsync(HubCallerContext context, Guid sessionId, Guid transferId)
    {
        TransferPermit permit; string sender; string receiver;
        lock (gate)
        {
            var binding = Guard(context); var session = sessions.RequirePaired(binding.ActorId, sessionId);
            if (transferId == Guid.Empty) throw new DomainException("TRANSFER_ID_INVALID", 400);
            var recipientId = binding.ActorId == session.OwnerId ? session.GuestId!.Value : session.OwnerId;
            sender = binding.Context.ConnectionId; receiver = Online(recipientId).Context.ConnectionId;
            permit = new(Guid.NewGuid(), sessionId, binding.ActorId, recipientId, transferId, clock.GetUtcNow().AddSeconds(10));
        }
        await Send(token => hub.Clients.Client(receiver).FileOfferAuthorized(permit, token));
        await Send(token => hub.Clients.Client(sender).FileOfferAuthorized(permit, token));
        return permit;
    }

    public async Task<BatchOfferPermit> AuthorizeBatchOfferAsync(HubCallerContext context, Guid sessionId, Guid batchId)
    {
        BatchOfferPermit permit;
        string receiver;
        lock (gate)
        {
            var binding = Guard(context);
            var session = sessions.RequirePaired(binding.ActorId, sessionId);
            if (batchId == Guid.Empty) throw new DomainException("BATCH_ID_INVALID", 400);
            var recipientId = binding.ActorId == session.OwnerId ? session.GuestId!.Value : session.OwnerId;
            receiver = Online(recipientId).Context.ConnectionId;
            permit = new(Guid.NewGuid(), sessionId, binding.ActorId, recipientId, batchId, clock.GetUtcNow().AddSeconds(10));
        }
        await Send(token => hub.Clients.Client(receiver).BatchOfferAuthorized(permit, token));
        return permit;
    }

    public async Task NotifyJoinAsync(JoinRequestView request)
    {
        string? target;
        lock (gate) { target = Available(sessions.Snapshot(request.SessionId).OwnerId); }
        if (target is not null) await TryNotify(token => hub.Clients.Client(target).JoinRequested(request, token));
    }

    public async Task NotifySessionAsync(SessionView session)
    {
        string? owner; string? guest;
        lock (gate) { owner = Available(session.OwnerId); guest = session.GuestId is Guid id ? Available(id) : null; }
        if (guest is not null) await TryNotify(token => hub.Clients.Client(guest).SessionChanged(session, token));
        if (owner is not null) await TryNotify(token => hub.Clients.Client(owner).SessionChanged(session, token));
    }

    public async Task NotifyRequestResolvedAsync(JoinRequestView request, string reason)
    {
        string? target;
        lock (gate) target = Available(request.GuestId);
        if (target is not null) await TryNotify(token => hub.Clients.Client(target).JoinRequestResolved(request.RequestId, reason, token));
    }

    public async Task NotifyClosedAsync(SessionView session)
    {
        string[] targets;
        lock (gate)
        {
            targets = new[] { Available(session.OwnerId), session.GuestId is Guid id ? Available(id) : null }.OfType<string>().ToArray();
            negotiations.Remove(session.SessionId);
            foreach (var binding in bindings.Values) binding.Observed.Remove(session.SessionId);
        }
        foreach (var target in targets) await TryNotify(token => hub.Clients.Client(target).UserClosedSession(session.SessionId, token));
    }

    public async Task InvalidateAsync(Guid actorId, Guid credentialId, string reason)
    {
        Binding? binding;
        lock (gate)
        {
            if (!bindings.TryGetValue(actorId, out binding) || binding.CredentialId != credentialId) return;
            bindings.Remove(actorId);
        }
        try { await TryNotify(token => hub.Clients.Client(binding.Context.ConnectionId).CredentialInvalidated(reason, token)); }
        finally { binding.Context.Abort(); }
    }

    public async Task SweepAsync()
    {
        Binding[] snapshot;
        lock (gate) snapshot = bindings.Values.ToArray();
        foreach (var binding in snapshot)
        {
            if (!actors.IsCurrent(binding.ActorId, binding.CredentialId))
            {
                await InvalidateAsync(binding.ActorId, binding.CredentialId, "CREDENTIAL_EXPIRED"); continue;
            }
            Guid[] observed;
            lock (gate) observed = binding.Observed.ToArray();
            foreach (var sessionId in observed)
            {
                try { sessions.RequireMember(binding.ActorId, sessionId); }
                catch (DomainException)
                {
                    lock (gate) { binding.Observed.Remove(sessionId); negotiations.Remove(sessionId); }
                    await TryNotify(token => hub.Clients.Client(binding.Context.ConnectionId).ControlSessionExpired(sessionId, "SESSION_EXPIRED", token));
                }
            }
        }
        lock (gate)
        {
            foreach (var id in negotiations.Keys.ToArray())
                try { sessions.Snapshot(id); } catch (DomainException) { negotiations.Remove(id); }
        }
    }

    private string? Available(Guid actorId) => bindings.TryGetValue(actorId, out var binding)
        && !binding.Context.ConnectionAborted.IsCancellationRequested && actors.IsCurrent(actorId, binding.CredentialId) ? binding.Context.ConnectionId : null;
    private void Trim(Queue<DateTimeOffset> queue)
    {
        while (queue.TryPeek(out var timestamp) && timestamp <= clock.GetUtcNow().AddMinutes(-1)) queue.Dequeue();
    }
    private async Task Send(Func<CancellationToken, Task> operation)
    {
        using var timeout = new CancellationTokenSource(options.SendTimeout);
        await operation(timeout.Token);
    }
    private async Task TryNotify(Func<CancellationToken, Task> operation)
    {
        try { await Send(operation); }
        catch (OperationCanceledException) { logger.LogWarning("Control notification cancelled after its write deadline"); }
    }
}
