using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Actors;

namespace PeerDrop.Server.Features.Turn;

public static class TurnCredentialsEndpoint
{
    public static void MapTurnCredentials(this WebApplication app)
    {
        var group = app.MapGroup("/api").RequireAuthorization();
        group.MapGet("/turn-credentials", (HttpContext context, IOptions<TurnOptions> turnOptions, IConfiguration config, TimeProvider clock) =>
        {
            var options = turnOptions.Value;
            var secret = !string.IsNullOrEmpty(options.Secret) ? options.Secret : config["PEERDROP_TURN_SECRET"];
            if (string.IsNullOrEmpty(secret))
            {
                return Results.NotFound(new { error = "TURN_NOT_CONFIGURED" });
            }

            var server = !string.IsNullOrWhiteSpace(options.Server)
                ? options.Server
                : config["PEERDROP_TURN_SERVER"] ?? "localhost";

            var actorId = ActorAuthentication.ActorId(context.User);
            var urls = new[]
            {
                $"turn:{server}:3478?transport=udp",
                $"turn:{server}:3478?transport=tcp"
            };
            var credentials = TurnTokenGenerator.Generate(secret, actorId.ToString(), options.TtlSeconds, clock.GetUtcNow(), urls);
            return Results.Ok(credentials);
        });
    }
}
