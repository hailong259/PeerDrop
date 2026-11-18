using System.Security.Claims;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging.Abstractions;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class SignalingBackpressureTests
{
    [Fact]
    public async Task Slow_notification_cancels_underlying_write_without_failing_committed_state()
    {
        var clock = new ManualTimeProvider(); var actors = new ActorRegistry(clock); var actor = actors.Create();
        var sessions = new SessionRegistry(clock, new PairingCodeGenerator(), new());
        var client = new BlockedClient();
        var connections = new SignalRConnections(new TestHubContext(client), actors, sessions, clock, new() { SendTimeout = TimeSpan.FromMilliseconds(50) }, NullLogger<SignalRConnections>.Instance);
        await connections.RegisterAsync(new TestContext(actor.Identity));
        var created = sessions.Create(actor.Identity.ActorId);
        await connections.NotifySessionAsync(created.Session);
        Assert.True(client.WriteToken.IsCancellationRequested);
        Assert.Equal(created.Session, sessions.RequireMember(actor.Identity.ActorId, created.Session.SessionId));
    }

    private sealed class TestContext(ActorIdentity identity) : HubCallerContext
    {
        public override string ConnectionId => "blocked-connection";
        public override string? UserIdentifier => identity.ActorId.ToString();
        public override ClaimsPrincipal User => ActorAuthentication.Principal(identity);
        public override IDictionary<object, object?> Items { get; } = new Dictionary<object, object?>();
        public override IFeatureCollection Features { get; } = new FeatureCollection();
        public override CancellationToken ConnectionAborted => CancellationToken.None;
        public override void Abort() { }
    }
    private sealed class TestHubContext(BlockedClient client) : IHubContext<PeerHub, IPeerClient>
    {
        public IHubClients<IPeerClient> Clients { get; } = new TestClients(client);
        public IGroupManager Groups => throw new NotSupportedException();
    }
    private sealed class TestClients(BlockedClient client) : IHubClients<IPeerClient>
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
    private sealed class BlockedClient : IPeerClient
    {
        public CancellationToken WriteToken;
        public Task SessionChanged(SessionView session, CancellationToken cancellationToken = default)
        { WriteToken = cancellationToken; return Task.Delay(Timeout.Infinite, cancellationToken); }
        public Task JoinRequested(JoinRequestView request, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task JoinRequestResolved(Guid requestId, string reason, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task AttemptStarted(Attempt attempt, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SdpReceived(SdpEnvelope envelope, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task IceReceived(IceEnvelope envelope, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task FileOfferAuthorized(TransferPermit permit, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task ControlSessionExpired(Guid sessionId, string reason, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task UserClosedSession(Guid sessionId, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task CredentialInvalidated(string reason, CancellationToken cancellationToken = default) => Task.CompletedTask;
    }
}
