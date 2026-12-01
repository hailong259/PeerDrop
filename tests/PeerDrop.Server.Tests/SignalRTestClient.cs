using System.Collections.Concurrent;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.AspNetCore.SignalR;
using PeerDrop.Server.Features.Signaling;

namespace PeerDrop.Server.Tests;

public sealed class SignalRTestClient : IAsyncDisposable
{
    public HubConnection Connection { get; }
    public ConcurrentQueue<SdpEnvelope> ReceivedSdp { get; } = new();
    public ConcurrentQueue<TransferPermit> Permits { get; } = new();
    public ConcurrentQueue<Guid> ExpiredSessions { get; } = new();
    public ConcurrentQueue<Guid> UserClosedSessions { get; } = new();
    public ConcurrentQueue<string> InvalidCredentials { get; } = new();
    public TaskCompletionSource<Guid> Expired { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public TaskCompletionSource<SdpEnvelope> SdpArrived { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public TaskCompletionSource<TransferPermit> PermitArrived { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public TaskCompletionSource<Guid> UserClosed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public TaskCompletionSource<string> Invalidated { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public TaskCompletionSource Closed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public TaskCompletionSource<(Guid RequestId,string Reason)> JoinResolved { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private SignalRTestClient(ServerFixture app, TestActor actor, HttpMessageHandler? handlerOverride)
    {
        Connection = new HubConnectionBuilder().WithUrl(app.ConfiguredOrigin + "/hubs/peer", options =>
        {
            options.Transports = HttpTransportType.LongPolling;
            options.HttpMessageHandlerFactory = _ => handlerOverride ?? app.Server.CreateHandler();
            options.Headers["Origin"] = app.ConfiguredOrigin;
            options.Headers["Cookie"] = actor.CookieHeader;
            options.Headers["X-CSRF-TOKEN"] = actor.CsrfToken;
        }).Build();
        Connection.Closed += _ => { Closed.TrySetResult(); return Task.CompletedTask; };
        Connection.On<SdpEnvelope>("SdpReceived", value => { Add(ReceivedSdp, value); SdpArrived.TrySetResult(value); });
        Connection.On<TransferPermit>("FileOfferAuthorized", value => { Add(Permits, value); PermitArrived.TrySetResult(value); });
        Connection.On<Guid, string>("ControlSessionExpired", (id, _) => { Add(ExpiredSessions, id); Expired.TrySetResult(id); });
        Connection.On<Guid>("UserClosedSession", id => { Add(UserClosedSessions, id); UserClosed.TrySetResult(id); });
        Connection.On<string>("CredentialInvalidated", value => { Add(InvalidCredentials, value); Invalidated.TrySetResult(value); });
        Connection.On<Guid,string>("JoinRequestResolved", (id, reason) => JoinResolved.TrySetResult((id,reason)));
    }
    private static void Add<T>(ConcurrentQueue<T> queue, T value)
    {
        queue.Enqueue(value); while (queue.Count > 32) queue.TryDequeue(out _);
    }
    public static async Task<SignalRTestClient> ConnectAsync(ServerFixture app, TestActor actor, HttpMessageHandler? pollGate = null)
    {
        var client = new SignalRTestClient(app, actor, pollGate);
        try
        {
            await client.Connection.StartAsync(TestContext.Current.CancellationToken);
            // The transport handshake precedes OnConnectedAsync. An invocation
            // is dispatched after registration and is an actual server barrier.
            // Empty session is deliberately invalid; it grants no membership.
            var error = await Assert.ThrowsAsync<HubException>(() => client.Connection.InvokeAsync(
                "Heartbeat", Guid.Empty, TestContext.Current.CancellationToken));
            Assert.Contains("SESSION_EXPIRED", error.Message, StringComparison.Ordinal);
            return client;
        }
        catch { await client.DisposeAsync(); throw; }
    }
    public async ValueTask DisposeAsync() => await Connection.DisposeAsync();
}
