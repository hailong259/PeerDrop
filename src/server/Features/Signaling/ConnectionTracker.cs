using System.Collections.Concurrent;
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

    [LoggerMessage(Level = LogLevel.Error, Message = "Cleanup sweep failed for actor {ActorId}")]
    private static partial void LogBindingSweepFailed(ILogger logger, Guid actorId, Exception error);
    public sealed class Binding(Guid actorId, Guid credentialId, HubCallerContext context)
    {
        public Guid ActorId { get; } = actorId;
        public Guid CredentialId { get; } = credentialId;
        public HubCallerContext Context { get; } = context;
        public HashSet<Guid> Observed { get; } = [];
        public SlidingWindowBudget Calls { get; } = new(TimeSpan.FromMinutes(1));
        public System.Threading.Channels.Channel<Func<CancellationToken, Task>> Outbound { get; } =
            System.Threading.Channels.Channel.CreateBounded<Func<CancellationToken, Task>>(
                new System.Threading.Channels.BoundedChannelOptions(256)
                {
                    SingleReader = true,
                    SingleWriter = false,
                    FullMode = System.Threading.Channels.BoundedChannelFullMode.Wait
                });
        public CancellationTokenSource OutboundCts { get; } = new();

        public void CloseOutbound()
        {
            Outbound.Writer.TryComplete();
            try { OutboundCts.Cancel(); } catch (ObjectDisposedException) { }
        }
    }

    private static readonly TimeSpan ReplacementNoticeTimeout = TimeSpan.FromMilliseconds(350);
    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, Binding> _bindings = [];

    private void StartOutboundPump(Binding binding)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                await foreach (var work in binding.Outbound.Reader.ReadAllAsync(binding.OutboundCts.Token))
                {
                    await TryNotifyAsync(work, binding.OutboundCts.Token);
                }
            }
            catch (OperationCanceledException) when (binding.OutboundCts.IsCancellationRequested)
            {
            }
            finally
            {
                binding.OutboundCts.Dispose();
            }
        });
    }

    public async Task RegisterAsync(HubCallerContext context)
    {
        var actorId = ActorAuthentication.ActorId(context.User!);
        var credentialId = ActorAuthentication.CredentialId(context.User!);
        Binding? previous;
        Binding next;
        lock (_gate)
        {
            if (!actors.IsCurrent(actorId, credentialId))
                throw new HubException("UNAUTHENTICATED");

            _bindings.TryGetValue(actorId, out previous);
            if (_bindings.Count >= limits.MaxBindings && previous is null)
                throw new HubException("CONNECTION_CAPACITY");

            next = new(actorId, credentialId, context);
            _bindings[actorId] = next;
            actors.MarkConnected(actorId);
        }

        StartOutboundPump(next);

        if (previous is not null)
        {
            metrics?.RecordBindingReplaced();
            previous.CloseOutbound();
            try
            {
                var noticeTimeout = options.SendTimeout < ReplacementNoticeTimeout ? options.SendTimeout : ReplacementNoticeTimeout;
                using var timeout = new CancellationTokenSource(noticeTimeout, clock);
                await SendWithTimeoutAsync(
                    token => hub.Clients.Client(previous.Context.ConnectionId).CredentialInvalidated("CONNECTION_REPLACED", token),
                    timeout,
                    CancellationToken.None);
            }
            catch
            {
                // Best effort before aborting stale connection.
            }
            finally
            {
                previous.Context.Abort();
            }
        }
    }

    public void Unbind(Guid actorId, string connectionId)
    {
        Binding? removed = null;
        lock (_gate)
        {
            if (_bindings.TryGetValue(actorId, out var binding) && binding.Context.ConnectionId == connectionId)
            {
                _bindings.Remove(actorId);
                actors.MarkDisconnected(actorId);
                removed = binding;
            }
        }
        removed?.CloseOutbound();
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

    public ValueTask EnqueueOrderedAsync(Guid targetActorId, string expectedConnectionId, Func<CancellationToken, Task> operation)
    {
        Binding? binding;
        lock (_gate)
        {
            if (!_bindings.TryGetValue(targetActorId, out binding)
                || binding.Context.ConnectionId != expectedConnectionId
                || binding.Context.ConnectionAborted.IsCancellationRequested
                || !actors.IsCurrent(targetActorId, binding.CredentialId))
            {
                throw new DomainException("PEER_OFFLINE", 409);
            }
        }
        if (binding.Outbound.Writer.TryWrite(operation))
            return ValueTask.CompletedTask;
        return WriteOrderedSlowAsync(binding, operation);
    }

    private static async ValueTask WriteOrderedSlowAsync(Binding binding, Func<CancellationToken, Task> operation)
    {
        try
        {
            await binding.Outbound.Writer.WriteAsync(operation, binding.OutboundCts.Token);
        }
        catch (Exception ex) when (ex is OperationCanceledException or System.Threading.Channels.ChannelClosedException or ObjectDisposedException)
        {
            throw new DomainException("PEER_OFFLINE", 409);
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

        // Preserve strict FIFO SessionChanged -> JoinRequested for caller,
        // while notifying the independent peer in parallel.
        var callerTask = NotifyCallerObserveAsync(context.ConnectionId, session, pending);
        if (otherConnectionId is not null)
        {
            var peerTask = TryNotifyAsync(token => hub.Clients.Client(otherConnectionId).SessionChanged(session, token));
            await Task.WhenAll(callerTask, peerTask);
        }
        else
        {
            await callerTask;
        }
    }

    private async Task NotifyCallerObserveAsync(string connectionId, SessionView session, JoinRequestView[] pending)
    {
        await TryNotifyAsync(token => hub.Clients.Client(connectionId).SessionChanged(session, token));
        foreach (var request in pending)
            await TryNotifyAsync(token => hub.Clients.Client(connectionId).JoinRequested(request, token));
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

        if (guest is not null && owner is not null)
        {
            await Task.WhenAll(
                TryNotifyAsync(token => hub.Clients.Client(guest).SessionChanged(session, token)),
                TryNotifyAsync(token => hub.Clients.Client(owner).SessionChanged(session, token)));
        }
        else if (guest is not null)
        {
            await TryNotifyAsync(token => hub.Clients.Client(guest).SessionChanged(session, token));
        }
        else if (owner is not null)
        {
            await TryNotifyAsync(token => hub.Clients.Client(owner).SessionChanged(session, token));
        }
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
        if (targets.Length == 0) return;
        await Task.WhenAll(targets.Select(target =>
            TryNotifyAsync(token => hub.Clients.Client(target).UserClosedSession(sessionId, token))));
    }

    public async Task InvalidateAsync(Guid actorId, Guid credentialId, string reason, CancellationToken cancellationToken = default)
    {
        Binding? binding;
        lock (_gate)
        {
            if (!_bindings.TryGetValue(actorId, out binding) || binding.CredentialId != credentialId)
                return;
            _bindings.Remove(actorId);
            actors.MarkDisconnected(actorId);
        }

        binding.CloseOutbound();
        try
        {
            await TryNotifyAsync(token => hub.Clients.Client(binding.Context.ConnectionId).CredentialInvalidated(reason, token), cancellationToken);
        }
        finally
        {
            binding.Context.Abort();
        }
    }

    public async Task SweepBindingsAsync(Action<Guid> onSessionExpired, CancellationToken cancellationToken = default)
    {
        Binding[] snapshot;
        lock (_gate) snapshot = [.. _bindings.Values];

        var errors = new ConcurrentQueue<Exception>();
        await Parallel.ForEachAsync(
            snapshot,
            new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = cancellationToken },
            async (binding, ct) =>
            {
                try
                {
                    if (!actors.IsCurrent(binding.ActorId, binding.CredentialId))
                    {
                        await InvalidateAsync(binding.ActorId, binding.CredentialId, "CREDENTIAL_EXPIRED", ct);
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
                                hub.Clients.Client(binding.Context.ConnectionId).ControlSessionExpired(sessionId, "SESSION_EXPIRED", token), ct);
                        }
                    }
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    LogBindingSweepFailed(logger, binding.ActorId, ex);
                    errors.Enqueue(ex);
                }
            });

        if (!errors.IsEmpty)
        {
            throw new AggregateException(errors);
        }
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

    public async Task SendAsync(Func<CancellationToken, Task> operation, CancellationToken cancellationToken = default)
    {
        using var timeout = new CancellationTokenSource(options.SendTimeout, clock);
        await SendWithTimeoutAsync(operation, timeout, cancellationToken);
    }

    public async Task TryNotifyAsync(Func<CancellationToken, Task> operation, CancellationToken cancellationToken = default)
    {
        using var timeout = new CancellationTokenSource(options.SendTimeout, clock);
        try
        {
            await SendWithTimeoutAsync(operation, timeout, cancellationToken);
        }
        catch (TimeoutException)
        {
            // Already recorded and logged by SendWithTimeoutAsync.
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested && !timeout.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException)
        {
            if (!timeout.IsCancellationRequested)
            {
                metrics?.RecordNotificationTimeout();
                LogNotificationCancelled(logger);
            }
        }
    }

    private async Task SendWithTimeoutAsync(Func<CancellationToken, Task> operation, CancellationTokenSource timeout, CancellationToken cancellationToken)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token, cancellationToken);
        try
        {
            await operation(linked.Token);
        }
        catch (TimeoutException)
        {
            metrics?.RecordNotificationTimeout();
            LogNotificationCancelled(logger);
            throw;
        }
        catch (OperationCanceledException) when (timeout.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        {
            metrics?.RecordNotificationTimeout();
            LogNotificationCancelled(logger);
            throw;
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
