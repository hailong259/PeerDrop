using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Signaling;

public sealed partial class ConnectionTracker
{
    private readonly IHubContext<PeerHub, IPeerClient> hub;
    private readonly ActorRegistry actors;
    private readonly SessionRegistry sessions;
    private readonly TimeProvider clock;
    private readonly SignalingOptions options;
    private readonly LimitsOptions limits;
    private readonly ILogger logger;
    private readonly PeerDropMetrics? metrics;

    [ActivatorUtilitiesConstructor]
    public ConnectionTracker(
        IHubContext<PeerHub, IPeerClient> hub,
        ActorRegistry actors,
        SessionRegistry sessions,
        TimeProvider clock,
        IOptions<SignalingOptions> signalingOptions,
        IOptions<LimitsOptions> limitsOptions,
        ILogger<ConnectionTracker> logger,
        PeerDropMetrics? metrics = null)
        : this(hub, actors, sessions, clock, signalingOptions.Value, limitsOptions.Value, (ILogger)logger, metrics)
    {
    }

    public ConnectionTracker(
        IHubContext<PeerHub, IPeerClient> hub,
        ActorRegistry actors,
        SessionRegistry sessions,
        TimeProvider clock,
        SignalingOptions options,
        LimitsOptions limits,
        ILogger logger,
        PeerDropMetrics? metrics = null)
    {
        this.hub = hub;
        this.actors = actors;
        this.sessions = sessions;
        this.clock = clock;
        this.options = options;
        this.limits = limits;
        this.logger = logger;
        this.metrics = metrics;
    }

    internal int ActiveBindingCount
    {
        get { lock (_gate) return _bindings.Count; }
    }
    [LoggerMessage(Level = LogLevel.Warning, Message = "Control notification cancelled after its write deadline")]
    private static partial void LogNotificationCancelled(ILogger logger);
    public sealed class Binding(Guid actorId, Guid credentialId, HubCallerContext context)
    {
        public Guid ActorId { get; } = actorId;
        public Guid CredentialId { get; } = credentialId;
        public HubCallerContext Context { get; } = context;
        public HashSet<Guid> Observed { get; } = [];
        public SlidingWindowBudget Calls { get; } = new(TimeSpan.FromMinutes(1));
    }

    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, Binding> _bindings = [];

    public async Task RegisterAsync(HubCallerContext context)
    {
        var actorId = ActorAuthentication.ActorId(context.User!);
        var credentialId = ActorAuthentication.CredentialId(context.User!);
        Binding? previous;
        lock (_gate)
        {
            if (!actors.IsCurrent(actorId, credentialId))
                throw new HubException("UNAUTHENTICATED");

            _bindings.TryGetValue(actorId, out previous);
            if (_bindings.Count >= limits.MaxBindings && previous is null)
                throw new HubException("CONNECTION_CAPACITY");

            _bindings[actorId] = new(actorId, credentialId, context);
            actors.MarkConnected(actorId);
        }

        if (previous is not null)
        {
            try
            {
                await TryNotifyAsync(token =>
                    hub.Clients.Client(previous.Context.ConnectionId).CredentialInvalidated("CONNECTION_REPLACED", token));
            }
            finally
            {
                previous.Context.Abort();
            }
        }
    }

    public void Unbind(Guid actorId, string connectionId)
    {
        lock (_gate)
        {
            if (_bindings.TryGetValue(actorId, out var binding) && binding.Context.ConnectionId == connectionId)
                _bindings.Remove(actorId);
        }
    }

    public Binding Guard(HubCallerContext context)
    {
        lock (_gate)
        {
            var actorId = ActorAuthentication.ActorId(context.User!);
            if (!_bindings.TryGetValue(actorId, out var binding)
                || binding.Context.ConnectionId != context.ConnectionId
                || !actors.IsCurrent(actorId, binding.CredentialId))
            {
                throw new DomainException("UNAUTHENTICATED", 401);
            }

            if (!binding.Calls.TryConsume(clock.GetUtcNow(), options.MaxCallsPerMinute))
            {
                metrics?.RecordRateLimitRejected("signaling");
                throw new DomainException("SIGNALING_RATE_LIMITED", 429);
            }

            return binding;
        }
    }

    public string GetOnlineConnectionId(Guid actorId)
    {
        lock (_gate)
        {
            if (!_bindings.TryGetValue(actorId, out var binding)
                || binding.Context.ConnectionAborted.IsCancellationRequested
                || !actors.IsCurrent(actorId, binding.CredentialId))
            {
                throw new DomainException("PEER_OFFLINE", 409);
            }

            return binding.Context.ConnectionId;
        }
    }

    public async Task ObserveAsync(HubCallerContext context, Guid sessionId)
    {
        Binding binding;
        SessionView session;
        JoinRequestView[] pending;
        string? otherConnectionId = null;

        lock (_gate)
        {
            var actorId = ActorAuthentication.ActorId(context.User!);
            if (!_bindings.TryGetValue(actorId, out binding!)
                || binding.Context.ConnectionId != context.ConnectionId
                || !actors.IsCurrent(actorId, binding.CredentialId))
            {
                throw new DomainException("UNAUTHENTICATED", 401);
            }

            if (!binding.Calls.TryConsume(clock.GetUtcNow(), options.MaxCallsPerMinute))
            {
                metrics?.RecordRateLimitRejected("signaling");
                throw new DomainException("SIGNALING_RATE_LIMITED", 429);
            }

            session = sessions.RequireMember(binding.ActorId, sessionId);
            binding.Observed.Add(sessionId);
            sessions.Heartbeat(binding.ActorId, sessionId);
            pending = session.OwnerId == binding.ActorId ? sessions.PendingForOwner(binding.ActorId, sessionId) : [];

            if (session.State == SessionState.Paired)
            {
                var otherActorId = session.OwnerId == binding.ActorId ? session.GuestId!.Value : session.OwnerId;
                if (_bindings.TryGetValue(otherActorId, out var otherBinding) && otherBinding.Observed.Contains(sessionId))
                    otherConnectionId = otherBinding.Context.ConnectionId;
            }
        }

        await TryNotifyAsync(token => hub.Clients.Client(context.ConnectionId).SessionChanged(session, token));
        if (otherConnectionId is not null)
            await TryNotifyAsync(token => hub.Clients.Client(otherConnectionId).SessionChanged(session, token));

        foreach (var request in pending)
            await TryNotifyAsync(token => hub.Clients.Client(context.ConnectionId).JoinRequested(request, token));
    }

    public void Heartbeat(HubCallerContext context, Guid sessionId)
    {
        var binding = Guard(context);
        sessions.Heartbeat(binding.ActorId, sessionId);
    }

    public async Task NotifyJoinAsync(JoinRequestView request)
    {
        var target = GetAvailableConnectionId(sessions.Snapshot(request.SessionId).OwnerId);
        if (target is not null)
            await TryNotifyAsync(token => hub.Clients.Client(target).JoinRequested(request, token));
    }

    public async Task NotifySessionAsync(SessionView session)
    {
        string? owner;
        string? guest;
        lock (_gate)
        {
            owner = AvailableUnsafe(session.OwnerId);
            guest = session.GuestId is Guid id ? AvailableUnsafe(id) : null;
        }

        if (guest is not null)
            await TryNotifyAsync(token => hub.Clients.Client(guest).SessionChanged(session, token));
        if (owner is not null)
            await TryNotifyAsync(token => hub.Clients.Client(owner).SessionChanged(session, token));
    }

    public async Task NotifyRequestResolvedAsync(JoinRequestView request, string reason)
    {
        var target = GetAvailableConnectionId(request.GuestId);
        if (target is not null)
            await TryNotifyAsync(token => hub.Clients.Client(target).JoinRequestResolved(request.RequestId, reason, token));
    }

    public string[] DetachClosedSession(SessionView session)
    {
        lock (_gate)
        {
            var targets = new[] { AvailableUnsafe(session.OwnerId), session.GuestId is Guid id ? AvailableUnsafe(id) : null }
                .OfType<string>()
                .ToArray();
            foreach (var binding in _bindings.Values)
                binding.Observed.Remove(session.SessionId);
            return targets;
        }
    }

    public async Task NotifyClosedTargetsAsync(Guid sessionId, string[] targets)
    {
        foreach (var target in targets)
            await TryNotifyAsync(token => hub.Clients.Client(target).UserClosedSession(sessionId, token));
    }

    public async Task InvalidateAsync(Guid actorId, Guid credentialId, string reason)
    {
        Binding? binding;
        lock (_gate)
        {
            if (!_bindings.TryGetValue(actorId, out binding) || binding.CredentialId != credentialId)
                return;
            _bindings.Remove(actorId);
        }

        try
        {
            await TryNotifyAsync(token => hub.Clients.Client(binding.Context.ConnectionId).CredentialInvalidated(reason, token));
        }
        finally
        {
            binding.Context.Abort();
        }
    }

    public async Task SweepBindingsAsync(Action<Guid> onSessionExpired)
    {
        Binding[] snapshot;
        lock (_gate) snapshot = [.. _bindings.Values];

        await Parallel.ForEachAsync(
            snapshot,
            new ParallelOptions { MaxDegreeOfParallelism = 8 },
            async (binding, ct) =>
            {
                if (!actors.IsCurrent(binding.ActorId, binding.CredentialId))
                {
                    await InvalidateAsync(binding.ActorId, binding.CredentialId, "CREDENTIAL_EXPIRED");
                    return;
                }

                Guid[] observed;
                lock (_gate) observed = [.. binding.Observed];

                foreach (var sessionId in observed)
                {
                    if (!sessions.TryGetMember(binding.ActorId, sessionId, out _))
                    {
                        lock (_gate) binding.Observed.Remove(sessionId);
                        onSessionExpired(sessionId);
                        await TryNotifyAsync(token =>
                            hub.Clients.Client(binding.Context.ConnectionId).ControlSessionExpired(sessionId, "SESSION_EXPIRED", token));
                    }
                }
            });
    }

    public object GetDiagnostics()
    {
        lock (_gate)
        {
            return new
            {
                Bindings = _bindings.Select(b => new
                {
                    ActorId = b.Key,
                    b.Value.CredentialId,
                    b.Value.Context.ConnectionId,
                    IsAborted = b.Value.Context.ConnectionAborted.IsCancellationRequested,
                    IsCurrent = actors.IsCurrent(b.Key, b.Value.CredentialId),
                    Observed = b.Value.Observed.ToArray()
                }).ToArray()
            };
        }
    }

    public async Task SendAsync(Func<CancellationToken, Task> operation)
    {
        using var timeout = new CancellationTokenSource(options.SendTimeout, clock);
        await operation(timeout.Token);
    }

    public async Task TryNotifyAsync(Func<CancellationToken, Task> operation)
    {
        try
        {
            await SendAsync(operation);
        }
        catch (OperationCanceledException)
        {
            metrics?.RecordNotificationTimeout();
            LogNotificationCancelled(logger);
        }
    }

    private string? GetAvailableConnectionId(Guid actorId)
    {
        lock (_gate) return AvailableUnsafe(actorId);
    }

    private string? AvailableUnsafe(Guid actorId) =>
        _bindings.TryGetValue(actorId, out var binding)
        && !binding.Context.ConnectionAborted.IsCancellationRequested
        && actors.IsCurrent(actorId, binding.CredentialId)
            ? binding.Context.ConnectionId
            : null;
}
