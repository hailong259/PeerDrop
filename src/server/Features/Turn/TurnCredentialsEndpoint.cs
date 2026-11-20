using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using PeerDrop.Server.Features.Actors;

namespace PeerDrop.Server.Features.Turn;

public sealed record TurnCredentials(string Username, string Credential, int TtlSeconds, string[] Urls);

public static class TurnTokenGenerator
{
    public static TurnCredentials Generate(string secret, string actorId, int ttlSeconds, DateTimeOffset now, string[] urls)
    {
        var timestamp = now.ToUnixTimeSeconds() + ttlSeconds;
        var username = $"{timestamp}:{actorId}";
        using var hmac = new HMACSHA1(Encoding.UTF8.GetBytes(secret));
        var hash = hmac.ComputeHash(Encoding.UTF8.GetBytes(username));
        var credential = Convert.ToBase64String(hash);
        return new TurnCredentials(username, credential, ttlSeconds, urls);
    }
}

public static class TurnCredentialsEndpoint
{
    public static void MapTurnCredentials(this WebApplication app)
    {
        var group = app.MapGroup("/api").RequireAuthorization();
        group.MapGet("/turn-credentials", (HttpContext context, IConfiguration config) =>
        {
            var secret = config["PeerDrop:TurnSecret"] ?? config["PEERDROP_TURN_SECRET"];
            var server = config["PeerDrop:TurnServer"] ?? config["PEERDROP_TURN_SERVER"] ?? "localhost";
            if (string.IsNullOrEmpty(secret))
            {
                return Results.NotFound(new { error = "TURN_NOT_CONFIGURED" });
            }
            var actorId = ActorAuthentication.ActorId(context.User);
            var urls = new[] { $"turn:{server}:3478?transport=udp", $"turn:{server}:3478?transport=tcp" };
            var creds = TurnTokenGenerator.Generate(secret, actorId.ToString(), 1800, DateTimeOffset.UtcNow, urls);
            return Results.Ok(creds);
        });
    }
}
