using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Signaling;
[Authorize]
public sealed class PeerHub(SignalRConnections connections) : Hub<IPeerClient>
{
    private Guid ActorId => ActorAuthentication.ActorId(Context.User!);
    public override async Task OnConnectedAsync() { await connections.RegisterAsync(Context); await base.OnConnectedAsync(); }
    public override async Task OnDisconnectedAsync(Exception? exception) { connections.Unbind(ActorId, Context.ConnectionId); await base.OnDisconnectedAsync(exception); }
    public Task ObserveSession(Guid sessionId) => connections.ObserveAsync(Context, sessionId);
    public Task<Attempt> BeginAttempt(Guid sessionId) => connections.BeginAttemptAsync(Context, sessionId);
    public Task RelaySdp(SdpEnvelope envelope) => connections.RelaySdpAsync(Context, envelope);
    public Task RelayIce(IceEnvelope envelope) => connections.RelayIceAsync(Context, envelope);
    public Task Heartbeat(Guid sessionId) { connections.Heartbeat(Context, sessionId); return Task.CompletedTask; }
    public Task<TransferPermit> AuthorizeFileOffer(Guid sessionId, Guid transferId) => connections.AuthorizeFileOfferAsync(Context, sessionId, transferId);
    public Task<BatchOfferPermit> AuthorizeBatchOffer(Guid sessionId, Guid batchId) => connections.AuthorizeBatchOfferAsync(Context, sessionId, batchId);
}

public sealed class PeerHubErrors : IHubFilter
{
    public async ValueTask<object?> InvokeMethodAsync(HubInvocationContext invocationContext, Func<HubInvocationContext, ValueTask<object?>> next)
    {
        try { return await next(invocationContext); }
        catch (DomainException error) { throw new HubException(error.Code); }
        catch (TimeoutException) { throw new HubException("PEER_UNAVAILABLE"); }
        catch (OperationCanceledException) { throw new HubException("PEER_UNAVAILABLE"); }
    }
}
