using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;
using System.Text;

namespace PeerDrop.Server.Features.Turn;

public sealed record TurnCredentials(string Username, string Credential, int TtlSeconds, string[] Urls);

public static class TurnTokenGenerator
{
    [SuppressMessage("Security", "CA5350:Do Not Use Weak Cryptographic Algorithms", Justification = "Coturn --use-auth-secret requires HMAC-SHA1 per the TURN REST API specification.")]
    public static TurnCredentials Generate(string secret, string actorId, int ttlSeconds, DateTimeOffset now, string[] urls)
    {
        var timestamp = now.ToUnixTimeSeconds() + ttlSeconds;
        var username = $"{timestamp}:{actorId}";
        var hash = HMACSHA1.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(username));
        var credential = Convert.ToBase64String(hash);
        return new TurnCredentials(username, credential, ttlSeconds, urls);
    }

    [SuppressMessage("Security", "CA5350:Do Not Use Weak Cryptographic Algorithms", Justification = "Coturn --use-auth-secret requires HMAC-SHA1 per the TURN REST API specification.")]
    public static TurnCredentials GenerateBucketed(string secret, string actorId, int ttlSeconds, DateTimeOffset now, string[] urls)
    {
        var nowUnix = now.ToUnixTimeSeconds();
        var bucketSeconds = Math.Max(1, ttlSeconds / 2);
        var bucketStart = (nowUnix / bucketSeconds) * bucketSeconds;
        var expiry = bucketStart + ttlSeconds;
        var remainingTtl = (int)Math.Max(1, expiry - nowUnix);
        var username = $"{expiry}:{actorId}";
        var hash = HMACSHA1.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(username));
        var credential = Convert.ToBase64String(hash);
        return new TurnCredentials(username, credential, remainingTtl, urls);
    }
}
