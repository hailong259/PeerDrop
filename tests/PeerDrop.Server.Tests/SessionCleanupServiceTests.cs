using System.Security.Claims;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class SessionCleanupServiceTests
{
    [Fact]
    public async Task Tick_exception_is_logged_and_subsequent_ticks_continue_sweeping()
    {
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 11, 30, 0, 0, 0, TimeSpan.Zero));
        var sessionOptions = Options.Create(new SessionOptions { IdleTtl = TimeSpan.FromMinutes(10) });
        var limits = Options.Create(new LimitsOptions { SweepInterval = TimeSpan.FromSeconds(20) });
        var actors = new ActorRegistry(clock, limits);
        var sessions = new SessionRegistry(clock, new PairingCodeGenerator(), sessionOptions, limits);

        var actor1 = actors.Create();
        var actor2 = actors.Create();
        var s1 = sessions.Create(actor1.Identity.ActorId);
        var s2 = sessions.Create(actor2.Identity.ActorId);

        var hubClient = new FlakyClient();
        var connections = new SignalRConnections(
            new FakeHubContext(hubClient),
            actors,
            sessions,
            clock,
            new SignalingOptions { SendTimeout = TimeSpan.FromSeconds(5) },
            limits.Value,
            NullLogger<SignalRConnections>.Instance);

        await connections.RegisterAsync(new FakeCallerContext("conn-1", actor1.Identity));
        await connections.ObserveAsync(new FakeCallerContext("conn-1", actor1.Identity), s1.Session.SessionId);
        await connections.RegisterAsync(new FakeCallerContext("conn-2", actor2.Identity));
        await connections.ObserveAsync(new FakeCallerContext("conn-2", actor2.Identity), s2.Session.SessionId);

        var logger = new RecordingLogger<SessionCleanupService>();
        using var service = new SessionCleanupService(sessions, connections, clock, logger, limits);

        var token = TestContext.Current.CancellationToken;
        await service.StartAsync(token);
        try
        {
            // Give BackgroundService ExecuteAsync a moment to register its PeriodicTimer on FakeTimeProvider.
            await Task.Delay(50, token);

            // Advance past IdleTtl (10m) so tick 1 expires sessions and triggers ControlSessionExpired;
            // FlakyClient throws on first call.
            hubClient.ThrowNext = true;
            clock.Advance(TimeSpan.FromMinutes(11));

            await WaitUntilAsync(() => logger.Errors.Any(e => e.Exception is not null), () => $"Errors={logger.Errors.Count}, Expired={hubClient.ExpiredSessions.Count}, Healthy={service.IsHealthy}, Status={service.ExecuteTask?.Status}, Ex={service.ExecuteTask?.Exception}, ClientCalls={hubClient.Calls}");
            Assert.True(service.IsHealthy);
            Assert.NotEmpty(logger.Errors);
            Assert.Contains("boom-on-tick-1", logger.Errors[0].Exception!.ToString(), StringComparison.Ordinal);

            // Create and expire a third session, then trigger tick 2 to prove the loop stayed alive.
            var actor3 = actors.Create();
            var s3 = sessions.Create(actor3.Identity.ActorId);
            await connections.RegisterAsync(new FakeCallerContext("conn-3", actor3.Identity));
            await connections.ObserveAsync(new FakeCallerContext("conn-3", actor3.Identity), s3.Session.SessionId);

            hubClient.ThrowNext = false;
            await Task.Delay(50, token);
            clock.Advance(TimeSpan.FromMinutes(11));

            await WaitUntilAsync(() => hubClient.ExpiredSessions.Contains(s3.Session.SessionId), () => $"Errors={logger.Errors.Count}, Expired={hubClient.ExpiredSessions.Count}, Healthy={service.IsHealthy}");
            Assert.True(service.IsHealthy);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task Failing_binding_does_not_abort_remaining_bindings_in_same_sweep()
    {
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 11, 30, 0, 0, 0, TimeSpan.Zero));
        var sessionOptions = Options.Create(new SessionOptions { IdleTtl = TimeSpan.FromMinutes(10) });
        var limits = Options.Create(new LimitsOptions());
        var actors = new ActorRegistry(clock, limits);
        var sessions = new SessionRegistry(clock, new PairingCodeGenerator(), sessionOptions, limits);

        var hubClient = new SelectiveFailingClient();
        var connections = new SignalRConnections(
            new FakeHubContext(hubClient),
            actors,
            sessions,
            clock,
            new SignalingOptions { SendTimeout = TimeSpan.FromSeconds(5) },
            limits.Value,
            NullLogger<SignalRConnections>.Instance);

        var expectedExpired = new List<Guid>();
        for (var i = 0; i < 16; i++)
        {
            var actor = actors.Create();
            var created = sessions.Create(actor.Identity.ActorId);
            await connections.RegisterAsync(new FakeCallerContext($"conn-{i}", actor.Identity));
            await connections.ObserveAsync(new FakeCallerContext($"conn-{i}", actor.Identity), created.Session.SessionId);
            if (i < 4)
            {
                hubClient.FailSessions.Add(created.Session.SessionId);
            }
            else
            {
                expectedExpired.Add(created.Session.SessionId);
            }
        }

        clock.Advance(TimeSpan.FromMinutes(11));
        sessions.SweepExpired();

        await Assert.ThrowsAsync<AggregateException>(() => connections.SweepAsync(TestContext.Current.CancellationToken));

        foreach (var id in expectedExpired)
        {
            Assert.Contains(id, hubClient.ExpiredSessions);
        }
    }

    [Fact]
    public async Task Stopping_service_cancels_inflight_sweep_via_stopping_token()
    {
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 11, 30, 0, 0, 0, TimeSpan.Zero));
        var sessionOptions = Options.Create(new SessionOptions { IdleTtl = TimeSpan.FromMinutes(10) });
        var limits = Options.Create(new LimitsOptions { SweepInterval = TimeSpan.FromSeconds(20) });
        var actors = new ActorRegistry(clock, limits);
        var sessions = new SessionRegistry(clock, new PairingCodeGenerator(), sessionOptions, limits);

        var hubClient = new BlockingClient();
        var connections = new SignalRConnections(
            new FakeHubContext(hubClient),
            actors,
            sessions,
            clock,
            new SignalingOptions { SendTimeout = TimeSpan.FromMinutes(10) },
            limits.Value,
            NullLogger<SignalRConnections>.Instance);

        var actor = actors.Create();
        var s = sessions.Create(actor.Identity.ActorId);
        await connections.RegisterAsync(new FakeCallerContext("conn-1", actor.Identity));
        await connections.ObserveAsync(new FakeCallerContext("conn-1", actor.Identity), s.Session.SessionId);

        using var service = new SessionCleanupService(sessions, connections, clock, NullLogger<SessionCleanupService>.Instance, limits);
        await service.StartAsync(TestContext.Current.CancellationToken);
        await Task.Delay(50, TestContext.Current.CancellationToken);

        clock.Advance(TimeSpan.FromMinutes(11));
        await hubClient.Started.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        await service.StopAsync(TestContext.Current.CancellationToken).WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.True(hubClient.ObservedCancellation);
    }

    private static async Task WaitUntilAsync(Func<bool> predicate, Func<string>? diagnostics = null)
    {
        for (var i = 0; i < 100; i++)
        {
            if (predicate()) return;
            await Task.Delay(20, TestContext.Current.CancellationToken);
        }

        Assert.Fail($"Condition was not met within timeout. {diagnostics?.Invoke()}");
    }

    private sealed class RecordingLogger<T> : ILogger<T>
    {
        public List<(LogLevel Level, Exception? Exception, string Message)> Errors { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (logLevel >= LogLevel.Error)
            {
                lock (Errors) Errors.Add((logLevel, exception, formatter(state, exception)));
            }
        }
    }

    private sealed class FakeCallerContext(string connectionId, ActorIdentity identity) : HubCallerContext
    {
        public override string ConnectionId { get; } = connectionId;
        public override string? UserIdentifier => identity.ActorId.ToString();
        public override ClaimsPrincipal User { get; } = ActorAuthentication.Principal(identity);
        public override IDictionary<object, object?> Items { get; } = new Dictionary<object, object?>();
        public override IFeatureCollection Features { get; } = new FeatureCollection();
        public override CancellationToken ConnectionAborted => CancellationToken.None;
        public override void Abort() { }
    }

    private sealed class FakeHubContext(IPeerClient client) : IHubContext<PeerHub, IPeerClient>
    {
        public IHubClients<IPeerClient> Clients { get; } = new FakeHubClients(client);
        public IGroupManager Groups => throw new NotSupportedException();
    }

    private sealed class FakeHubClients(IPeerClient client) : IHubClients<IPeerClient>
    {
        public IPeerClient All => throw new NotSupportedException();
        public IPeerClient AllExcept(IReadOnlyList<string> excludedConnectionIds) => throw new NotSupportedException();
        public IPeerClient Client(string connectionId) => client;
        public IPeerClient Clients(IReadOnlyList<string> connectionIds) => throw new NotSupportedException();
        public IPeerClient Group(string groupName) => throw new NotSupportedException();
        public IPeerClient GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) => throw new NotSupportedException();
        public IPeerClient Groups(IReadOnlyList<string> groupNames) => throw new NotSupportedException();
        public IPeerClient User(string userId) => throw new NotSupportedException();
        public IPeerClient Users(IReadOnlyList<string> userIds) => throw new NotSupportedException();
    }

    private sealed class FlakyClient : IPeerClient
    {
        public bool ThrowNext;
        public int Calls;
        public HashSet<Guid> ExpiredSessions { get; } = [];

        public Task SessionChanged(SessionView session, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task JoinRequested(JoinRequestView request, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task JoinRequestResolved(Guid requestId, string reason, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task AttemptStarted(Attempt attempt, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SdpReceived(SdpEnvelope envelope, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task IceReceived(IceEnvelope envelope, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task FileOfferAuthorized(TransferPermit permit, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task BatchOfferAuthorized(BatchOfferPermit permit, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task UserClosedSession(Guid sessionId, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task CredentialInvalidated(string reason, CancellationToken cancellationToken = default) => Task.CompletedTask;

        public Task ControlSessionExpired(Guid sessionId, string reason, CancellationToken cancellationToken = default)
        {
            Interlocked.Increment(ref Calls);
            if (ThrowNext)
            {
                throw new InvalidOperationException("boom-on-tick-1");
            }

            lock (ExpiredSessions) ExpiredSessions.Add(sessionId);
            return Task.CompletedTask;
        }
    }

    private sealed class SelectiveFailingClient : IPeerClient
    {
        public HashSet<Guid> FailSessions { get; } = [];
        public HashSet<Guid> ExpiredSessions { get; } = [];

        public Task SessionChanged(SessionView session, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task JoinRequested(JoinRequestView request, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task JoinRequestResolved(Guid requestId, string reason, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task AttemptStarted(Attempt attempt, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SdpReceived(SdpEnvelope envelope, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task IceReceived(IceEnvelope envelope, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task FileOfferAuthorized(TransferPermit permit, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task BatchOfferAuthorized(BatchOfferPermit permit, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task UserClosedSession(Guid sessionId, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task CredentialInvalidated(string reason, CancellationToken cancellationToken = default) => Task.CompletedTask;

        public Task ControlSessionExpired(Guid sessionId, string reason, CancellationToken cancellationToken = default)
        {
            if (FailSessions.Contains(sessionId))
            {
                throw new InvalidOperationException($"boom-{sessionId}");
            }

            lock (ExpiredSessions) ExpiredSessions.Add(sessionId);
            return Task.CompletedTask;
        }
    }

    private sealed class BlockingClient : IPeerClient
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool ObservedCancellation { get; private set; }

        public Task SessionChanged(SessionView session, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task JoinRequested(JoinRequestView request, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task JoinRequestResolved(Guid requestId, string reason, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task AttemptStarted(Attempt attempt, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SdpReceived(SdpEnvelope envelope, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task IceReceived(IceEnvelope envelope, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task FileOfferAuthorized(TransferPermit permit, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task BatchOfferAuthorized(BatchOfferPermit permit, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task UserClosedSession(Guid sessionId, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task CredentialInvalidated(string reason, CancellationToken cancellationToken = default) => Task.CompletedTask;

        public async Task ControlSessionExpired(Guid sessionId, string reason, CancellationToken cancellationToken = default)
        {
            Started.TrySetResult();
            try
            {
                await Task.Delay(Timeout.Infinite, cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                ObservedCancellation = true;
                throw;
            }
        }
    }
}
