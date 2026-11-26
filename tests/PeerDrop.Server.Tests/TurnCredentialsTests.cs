using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;
using System.Text;
using PeerDrop.Server.Features.Turn;
using Xunit;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class TurnCredentialsTests
{
    [Fact]
    [SuppressMessage("Security", "CA5350:Do Not Use Weak Cryptographic Algorithms", Justification = "Verifies TURN REST API HMAC-SHA1 credential format.")]
    public void GenerateCredentials_creates_valid_hmac_sha1_token()
    {
        var secret = "test_secret_123";
        var ttlSeconds = 1800;
        var now = DateTimeOffset.UtcNow;
        var unixTimestamp = now.ToUnixTimeSeconds() + ttlSeconds;
        var username = $"{unixTimestamp}:user1";
        using var hmac = new HMACSHA1(Encoding.UTF8.GetBytes(secret));
        var hash = hmac.ComputeHash(Encoding.UTF8.GetBytes(username));
        var expectedCredential = Convert.ToBase64String(hash);

        var actual = TurnTokenGenerator.Generate(secret, "user1", ttlSeconds, now, ["turn:relay.local:3478"]);
        Assert.Equal(username, actual.Username);
        Assert.Equal(expectedCredential, actual.Credential);
        Assert.Equal(ttlSeconds, actual.TtlSeconds);
        Assert.Contains("turn:relay.local:3478", actual.Urls);
    }
}
