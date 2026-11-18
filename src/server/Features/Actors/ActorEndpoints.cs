using Microsoft.AspNetCore.Antiforgery;
using PeerDrop.Server.Features.Signaling;

namespace PeerDrop.Server.Features.Actors;

public static class ActorEndpoints
{
    public static void MapActors(this WebApplication app)
    {
        app.MapPost("/api/actor", (HttpContext context, ActorRegistry registry, IAntiforgery antiforgery) =>
        {
            if (context.Request.Headers["X-PeerDrop-Bootstrap"] != "1") return Results.StatusCode(403);
            if (!context.Request.HasJsonContentType()) return Results.StatusCode(415);
            var existing = registry.Authenticate(context.Request.Cookies[ActorAuthentication.CookieName] ?? "");
            var issued = existing is null ? registry.Create() : null;
            var identity = existing ?? issued!.Identity;
            if (issued is not null) SetCookie(context, issued);
            context.User = ActorAuthentication.Principal(identity);
            return Reply(context, identity, antiforgery);
        });

        app.MapGet("/api/actor", (HttpContext context, ActorRegistry registry, IAntiforgery antiforgery) =>
        {
            var identity = registry.Authenticate(context.Request.Cookies[ActorAuthentication.CookieName]!);
            return Reply(context, identity!, antiforgery);
        }).RequireAuthorization();

        app.MapPost("/api/actor/renew", async (HttpContext context, ActorRegistry registry, IAntiforgery antiforgery, SignalRConnections connections) =>
        {
            var actorId = ActorAuthentication.ActorId(context.User);
            var previousCredential = ActorAuthentication.CredentialId(context.User);
            var issued = registry.Renew(actorId, previousCredential);
            SetCookie(context, issued);
            context.User = ActorAuthentication.Principal(issued.Identity);
            await connections.InvalidateAsync(actorId, previousCredential, "CREDENTIAL_ROTATED");
            return Reply(context, issued.Identity, antiforgery);
        }).RequireAuthorization();
    }

    private static IResult Reply(HttpContext context, ActorIdentity identity, IAntiforgery antiforgery)
    {
        context.Response.Headers.CacheControl = "no-store";
        return Results.Ok(new { identity.ActorId, identity.ExpiresAt, csrfToken = antiforgery.GetAndStoreTokens(context).RequestToken });
    }

    private static void SetCookie(HttpContext context, IssuedCredential issued) => context.Response.Cookies.Append(
        ActorAuthentication.CookieName, issued.Value,
        new CookieOptions { Secure = true, HttpOnly = true, SameSite = SameSiteMode.Strict, Path = "/", Expires = issued.Identity.ExpiresAt, IsEssential = true });
}
