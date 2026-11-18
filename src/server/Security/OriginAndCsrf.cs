using Microsoft.AspNetCore.Antiforgery;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Security;

public sealed class OriginAndCsrf(RequestDelegate next, IConfiguration config)
{
    public async Task InvokeAsync(HttpContext context, IAntiforgery antiforgery)
    {
        var request = context.Request;
        if (request.Path.StartsWithSegments("/api") || request.Path.StartsWithSegments("/hubs"))
        {
            var origin = new Uri(config["PeerDrop:PublicOrigin"]!);
            if (!string.Equals(request.Host.Value, origin.Authority, StringComparison.OrdinalIgnoreCase)) throw new DomainException("HOST_REJECTED", 403);
            var mutation = !HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method) && !HttpMethods.IsOptions(request.Method);
            var suppliedOrigin = request.Headers.Origin.ToString();
            if ((mutation || context.WebSockets.IsWebSocketRequest || suppliedOrigin.Length > 0)
                && !string.Equals(suppliedOrigin, origin.GetLeftPart(UriPartial.Authority), StringComparison.Ordinal)) throw new DomainException("ORIGIN_REJECTED", 403);
            if (mutation && request.Path != "/api/actor" && context.User.Identity?.IsAuthenticated == true)
                await antiforgery.ValidateRequestAsync(context);
        }
        await next(context);
    }
}
