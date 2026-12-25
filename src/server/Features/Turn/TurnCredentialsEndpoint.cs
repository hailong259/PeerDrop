using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Actors;

namespace PeerDrop.Server.Features.Turn;

public static class TurnCredentialsEndpoint
{
    public static void MapTurnCredentials(this WebApplication app)
    {
        var group = app.MapGroup("/api").RequireAuthorization();
        group.MapGet("/turn-credentials", (HttpContext context, IOptions<TurnOptions> turnOptions, TimeProvider clock, PeerDrop.Server.Infrastructure.PeerDropMetrics? metrics = null) =>
        {
            var options = turnOptions.Value;
            if (string.IsNullOrEmpty(options.Secret) || string.IsNullOrWhiteSpace(options.Server))
            {
                return TypedResults.Problem(
                    statusCode: StatusCodes.Status404NotFound,
                    title: "TURN_NOT_CONFIGURED",
                    extensions: new Dictionary<string, object?> { ["code"] = "TURN_NOT_CONFIGURED" });
            }

            var server = options.Server.Trim();

            var actorId = ActorAuthentication.ActorId(context.User);
            var urls = new List<string>(3);
            if (options.EnableUdp)
            {
                urls.Add($"turn:{server}:{options.Port}?transport=udp");
            }
            if (options.EnableTcp)
            {
                urls.Add($"turn:{server}:{options.Port}?transport=tcp");
            }
            if (options.EnableTls && options.TlsPort is int tlsPort)
            {
                urls.Add($"turns:{server}:{tlsPort}?transport=tcp");
            }
            if (urls.Count == 0)
            {
                return TypedResults.Problem(
                    statusCode: StatusCodes.Status404NotFound,
                    title: "TURN_NOT_CONFIGURED",
                    extensions: new Dictionary<string, object?> { ["code"] = "TURN_NOT_CONFIGURED" });
            }

            var credentials = TurnTokenGenerator.GenerateBucketed(options.Secret, actorId.ToString(), options.TtlSeconds, clock.GetUtcNow(), [.. urls]);
            metrics?.RecordTurnCredentialIssued();
            return Results.Ok(credentials);
        }).RequireRateLimiting("turn-credentials");
    }
}
