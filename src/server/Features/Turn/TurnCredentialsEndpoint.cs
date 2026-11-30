using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Actors;

namespace PeerDrop.Server.Features.Turn;

public static class TurnCredentialsEndpoint
{
    public static void MapTurnCredentials(this WebApplication app)
    {
        var group = app.MapGroup("/api").RequireAuthorization();
        group.MapGet("/turn-credentials", (HttpContext context, IOptions<TurnOptions> turnOptions, TimeProvider clock) =>
        {
            var options = turnOptions.Value;
            if (string.IsNullOrEmpty(options.Secret))
            {
                return TypedResults.Problem(
                    statusCode: StatusCodes.Status404NotFound,
                    title: "TURN_NOT_CONFIGURED",
                    extensions: new Dictionary<string, object?> { ["code"] = "TURN_NOT_CONFIGURED" });
            }

            var server = string.IsNullOrWhiteSpace(options.Server) ? "localhost" : options.Server;

            var actorId = ActorAuthentication.ActorId(context.User);
            var urls = new[]
            {
                $"turn:{server}:3478?transport=udp",
                $"turn:{server}:3478?transport=tcp"
            };
            var credentials = TurnTokenGenerator.Generate(options.Secret, actorId.ToString(), options.TtlSeconds, clock.GetUtcNow(), urls);
            return Results.Ok(credentials);
        }).RequireRateLimiting("turn-credentials");
    }
}
