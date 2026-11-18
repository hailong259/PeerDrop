using Microsoft.AspNetCore.Antiforgery;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Security;

public sealed class OriginAndCsrf(RequestDelegate next, PublicOrigin origin)
{
    public async Task InvokeAsync(HttpContext context, IAntiforgery antiforgery)
    {
        var request = context.Request;
        if (request.Path.StartsWithSegments("/api") || request.Path.StartsWithSegments("/hubs"))
        {
            if (!origin.MatchesHost(request.Host)) throw new DomainException("HOST_REJECTED", 403);
            if (!string.Equals(request.Scheme, origin.Address.Scheme, StringComparison.OrdinalIgnoreCase))
                throw new DomainException("ORIGIN_REJECTED", 403);
            var webSocket = context.WebSockets.IsWebSocketRequest;
            var mutation = !webSocket && !HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method) && !HttpMethods.IsOptions(request.Method);
            var suppliedOrigin = request.Headers.Origin.ToString();
            if ((mutation || webSocket || suppliedOrigin.Length > 0)
                && !string.Equals(suppliedOrigin, origin.Origin, StringComparison.Ordinal)) throw new DomainException("ORIGIN_REJECTED", 403);
            if (mutation && request.Path != "/api/actor" && context.User.Identity?.IsAuthenticated == true)
                await antiforgery.ValidateRequestAsync(context);
        }
        await next(context);
    }
}
