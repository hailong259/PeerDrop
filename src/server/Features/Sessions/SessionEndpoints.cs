using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Infrastructure;
using PeerDrop.Server.Security;

namespace PeerDrop.Server.Features.Sessions;

public static class SessionEndpoints
{
    public sealed record JoinBody(string Code, string? Label = null);
    public sealed record CreateBody(string? Label = null, bool DirectJoin = false);
    public static void MapSessions(this WebApplication app)
    {
        var group = app.MapGroup("/api").RequireAuthorization();
        group.MapGet("/sessions/current", (HttpContext context, SessionRegistry registry, Guid? sessionId) =>
        {
            var actorId = ActorAuthentication.ActorId(context.User);
            var active = registry.FindActive(actorId, sessionId);
            if (active is null)
            {
                return TypedResults.Problem(
                    statusCode: StatusCodes.Status404NotFound,
                    title: "NO_ACTIVE_SESSION",
                    extensions: new Dictionary<string, object?> { ["code"] = "NO_ACTIVE_SESSION" });
            }
            return Results.Ok(new { session = active });
        });
        group.MapPost("/sessions", (CreateBody? body, HttpContext context, SessionRegistry registry, PublicOrigin origin) =>
        {
            var created = registry.Create(ActorAuthentication.ActorId(context.User), body?.Label ?? "", body?.DirectJoin ?? false);
            return new { created.Session, Invitation = ForClient(created.Invitation, origin) };
        });
        group.MapPost("/join-requests", async (JoinBody body, HttpContext context, SessionRegistry registry, SignalRConnections connections) =>
        {
            var outcome = registry.RequestJoinOutcome(ActorAuthentication.ActorId(context.User), body.Code ?? "", ClientIp.GetPartitionKey(context), body.Label ?? "");
            if (outcome.PairedSession is not null)
            {
                await connections.NotifySessionAsync(outcome.PairedSession);
                return Results.Ok(new { session = outcome.PairedSession });
            }
            await connections.NotifyJoinAsync(outcome.Request!);
            return Results.Ok(outcome.Request);
        }).RequireRateLimiting("pairing");
        group.MapPost("/sessions/{sessionId:guid}/requests/{requestId:guid}/approve", async (Guid sessionId, Guid requestId, HttpContext context, SessionRegistry registry, SignalRConnections connections) =>
        {
            var outcome = registry.ApproveWithPending(ActorAuthentication.ActorId(context.User), sessionId, requestId);
            await connections.NotifySessionAsync(outcome.Session);
            foreach (var request in outcome.Requests.Where(request => request.GuestId != outcome.Session.GuestId)) await connections.NotifyRequestResolvedAsync(request, "SESSION_PAIRED");
            return outcome.Session;
        }).RequireRateLimiting("pairing");
        group.MapPost("/sessions/{sessionId:guid}/requests/{requestId:guid}/reject", async (Guid sessionId, Guid requestId, HttpContext context, SessionRegistry registry, SignalRConnections connections) =>
        {
            var request = registry.RejectPending(ActorAuthentication.ActorId(context.User), sessionId, requestId);
            await connections.NotifyRequestResolvedAsync(request, "OWNER_REJECTED"); return Results.NoContent();
        }).RequireRateLimiting("pairing");
        group.MapPost("/sessions/{sessionId:guid}/invitation", async (Guid sessionId, HttpContext context, SessionRegistry registry, SignalRConnections connections, PublicOrigin origin) =>
        {
            var outcome = registry.RefreshWithPending(ActorAuthentication.ActorId(context.User), sessionId);
            foreach (var request in outcome.Requests) await connections.NotifyRequestResolvedAsync(request, "INVITATION_REFRESHED");
            return ForClient(outcome.Invitation, origin);
        });
        group.MapPost("/sessions/{sessionId:guid}/close", async (Guid sessionId, HttpContext context, SessionRegistry registry, SignalRConnections connections) =>
        {
            var actorId = ActorAuthentication.ActorId(context.User);
            var outcome = registry.CloseWithPending(actorId, sessionId);
            foreach (var request in outcome.Requests) await connections.NotifyRequestResolvedAsync(request, "OWNER_CLOSED");
            await connections.NotifyClosedAsync(outcome.Session); return Results.NoContent();
        });
    }

    private static InvitationReply ForClient(Invitation invitation, PublicOrigin origin) =>
        new(invitation.Code, invitation.ExpiresAt, origin.InvitationUrl(invitation.Code));
}
