using Microsoft.AspNetCore.Antiforgery;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Security;

namespace PeerDrop.Server.Features.Actors;

public static class ActorEndpoints
{
    public static void MapActors(this WebApplication app)
    {
        app.MapPost("/api/actor", (HttpContext context, ActorRegistry registry, IAntiforgery antiforgery, PublicOrigin origin) =>
        {
            if (context.Request.Headers["X-PeerDrop-Bootstrap"] != "1")
            {
                return TypedResults.Problem(
                    statusCode: StatusCodes.Status403Forbidden,
                    title: "BOOTSTRAP_HEADER_REQUIRED",
                    extensions: new Dictionary<string, object?> { ["code"] = "BOOTSTRAP_HEADER_REQUIRED" });
            }
            if (!context.Request.HasJsonContentType())
            {
                return TypedResults.Problem(
                    statusCode: StatusCodes.Status415UnsupportedMediaType,
                    title: "UNSUPPORTED_MEDIA_TYPE",
                    extensions: new Dictionary<string, object?> { ["code"] = "UNSUPPORTED_MEDIA_TYPE" });
            }
            var existing = registry.Authenticate(context.Request.Cookies[origin.ActorCookieName] ?? "");
            var issued = existing is null ? registry.Create() : null;
            var identity = existing ?? issued!.Identity;
            if (issued is not null) SetCookie(context, issued, origin);
            context.User = ActorAuthentication.Principal(identity);
            return Reply(context, identity, antiforgery);
        }).RequireRateLimiting("actor-create");

        app.MapGet("/api/actor", (HttpContext context, ActorRegistry registry, IAntiforgery antiforgery, PublicOrigin origin) =>
        {
            var identity = registry.Authenticate(context.Request.Cookies[origin.ActorCookieName]!);
            return Reply(context, identity!, antiforgery);
        }).RequireAuthorization();

        app.MapPost("/api/actor/renew", async (HttpContext context, ActorRegistry registry, IAntiforgery antiforgery, SignalRConnections connections, PublicOrigin origin) =>
        {
            var actorId = ActorAuthentication.ActorId(context.User);
            var previousCredential = ActorAuthentication.CredentialId(context.User);
            var issued = registry.Renew(actorId, previousCredential);
            SetCookie(context, issued, origin);
            context.User = ActorAuthentication.Principal(issued.Identity);
            await connections.InvalidateAsync(actorId, previousCredential, "CREDENTIAL_ROTATED");
            return Reply(context, issued.Identity, antiforgery);
        }).RequireAuthorization();
    }

    private static IResult Reply(HttpContext context, ActorIdentity identity, IAntiforgery antiforgery)
    {
        return Results.Ok(new { identity.ActorId, identity.ExpiresAt, csrfToken = antiforgery.GetAndStoreTokens(context).RequestToken });
    }

    private static void SetCookie(HttpContext context, IssuedCredential issued, PublicOrigin origin) => context.Response.Cookies.Append(
        origin.ActorCookieName, issued.Value,
        new CookieOptions { Secure = origin.IsHttps, HttpOnly = true, SameSite = SameSiteMode.Strict, Path = "/", Expires = issued.Identity.ExpiresAt, IsEssential = true });
}
