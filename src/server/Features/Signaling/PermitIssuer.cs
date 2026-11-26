using Microsoft.AspNetCore.SignalR;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Signaling;

public sealed partial class PermitIssuer(
    IHubContext<PeerHub, IPeerClient> hub,
    ConnectionTracker tracker,
    SessionRegistry sessions,
    TimeProvider clock,
    SignalingOptions options,
    ILogger logger)
{
    [LoggerMessage(Level = LogLevel.Information, Message = "SignalR AuthorizeBatchOfferAsync: Caller={CallerId}, SessionId={SessionId}, BatchId={BatchId}, Recipient={RecipientId}")]
    private static partial void LogAuthorizeBatchOffer(ILogger logger, Guid callerId, Guid sessionId, Guid batchId, Guid recipientId);

    public async Task<TransferPermit> AuthorizeFileOfferAsync(HubCallerContext context, Guid sessionId, Guid transferId)
    {
        var (senderConnectionId, receiverConnectionId, senderId, receiverId) =
            ResolveAuthorization(context, sessionId, transferId, "TRANSFER_ID_INVALID");

        var permit = new TransferPermit(
            Guid.NewGuid(),
            sessionId,
            senderId,
            receiverId,
            transferId,
            clock.GetUtcNow() + options.PermitTtl);

        await tracker.SendAsync(token => hub.Clients.Client(receiverConnectionId).FileOfferAuthorized(permit, token));
        await tracker.SendAsync(token => hub.Clients.Client(senderConnectionId).FileOfferAuthorized(permit, token));
        return permit;
    }

    public async Task<BatchOfferPermit> AuthorizeBatchOfferAsync(HubCallerContext context, Guid sessionId, Guid batchId)
    {
        var (_, receiverConnectionId, senderId, receiverId) =
            ResolveAuthorization(context, sessionId, batchId, "BATCH_ID_INVALID");

        LogAuthorizeBatchOffer(logger, senderId, sessionId, batchId, receiverId);

        var permit = new BatchOfferPermit(
            Guid.NewGuid(),
            sessionId,
            senderId,
            receiverId,
            batchId,
            clock.GetUtcNow() + options.PermitTtl);

        await tracker.SendAsync(token => hub.Clients.Client(receiverConnectionId).BatchOfferAuthorized(permit, token));
        return permit;
    }

    private (string SenderConnectionId, string ReceiverConnectionId, Guid SenderId, Guid ReceiverId) ResolveAuthorization(
        HubCallerContext context,
        Guid sessionId,
        Guid resourceId,
        string emptyIdErrorCode)
    {
        var binding = tracker.Guard(context);
        var session = sessions.RequirePaired(binding.ActorId, sessionId);
        if (resourceId == Guid.Empty)
            throw new DomainException(emptyIdErrorCode, 400);

        var recipientId = binding.ActorId == session.OwnerId ? session.GuestId!.Value : session.OwnerId;
        var receiverConnectionId = tracker.GetOnlineConnectionId(recipientId);
        return (binding.Context.ConnectionId, receiverConnectionId, binding.ActorId, recipientId);
    }
}
