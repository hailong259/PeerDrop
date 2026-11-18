using System.Net;
using System.Net.Http.Json;

namespace PeerDrop.Server.Tests;
[Trait("Layer", "Integration")]
public sealed class ActorAuthenticationTests
{
    [Fact]
    public async Task Bootstrap_sets_private_secure_cookie()
    {
        await using var app = new ServerFixture(); using var client = app.NewClient();
        var response = await client.PostAsJsonAsync("/api/actor", new { }, TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var cookie = response.Headers.GetValues("Set-Cookie").Single(v => v.StartsWith("__Host-peerdrop=", StringComparison.Ordinal));
        Assert.Contains("secure", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("httponly", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("samesite=strict", cookie, StringComparison.OrdinalIgnoreCase);
        var secret = cookie.Split(';')[0].Split('=')[1].Split('.')[^1];
        Assert.DoesNotContain(secret, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken), StringComparison.Ordinal);
        Assert.DoesNotContain(secret, app.Logs.Text, StringComparison.Ordinal);
    }
    [Fact]
    public async Task Forged_or_expired_cookie_returns_401()
    {
        await using var app = new ServerFixture(); using var forged = app.NewClient();
        forged.DefaultRequestHeaders.Add("Cookie", "__Host-peerdrop=forged");
        Assert.Equal(HttpStatusCode.Unauthorized, (await forged.GetAsync("/api/actor", TestContext.Current.CancellationToken)).StatusCode);
        var actor = await app.CreateActorAsync(); app.Clock.Advance(TimeSpan.FromHours(24));
        Assert.Equal(HttpStatusCode.Unauthorized, (await actor.Client.GetAsync("/api/actor", TestContext.Current.CancellationToken)).StatusCode);
    }
    [Fact]
    public async Task Cross_origin_bootstrap_and_missing_csrf_are_rejected()
    {
        await using var app = new ServerFixture(); using var foreign = app.NewClient();
        foreign.DefaultRequestHeaders.Remove("Origin"); foreign.DefaultRequestHeaders.Add("Origin", "https://attacker.invalid");
        Assert.Equal(HttpStatusCode.Forbidden, (await foreign.PostAsJsonAsync("/api/actor", new { }, TestContext.Current.CancellationToken)).StatusCode);
        var actor = await app.CreateActorAsync(); actor.Client.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.Forbidden, (await actor.Client.PostAsJsonAsync("/api/actor/renew", new { }, TestContext.Current.CancellationToken)).StatusCode);
    }
    [Fact]
    public async Task Renew_rotates_verifier_and_keeps_actor_id()
    {
        await using var app = new ServerFixture(); var actor = await app.CreateActorAsync();
        var response = await actor.Client.PostAsJsonAsync("/api/actor/renew", new { }, TestContext.Current.CancellationToken); Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>(TestContext.Current.CancellationToken);
        Assert.Equal(actor.ActorId, body.GetProperty("actorId").GetGuid());
        using var oldClient = app.NewClient(); oldClient.DefaultRequestHeaders.Add("Cookie", actor.Cookie);
        Assert.Equal(HttpStatusCode.Unauthorized, (await oldClient.GetAsync("/api/actor", TestContext.Current.CancellationToken)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await actor.Client.GetAsync("/api/actor", TestContext.Current.CancellationToken)).StatusCode);
    }

    [Theory]
    [InlineData("Origin")]
    [InlineData("X-PeerDrop-Bootstrap")]
    public async Task Bootstrap_requires_origin_and_custom_header(string header)
    {
        await using var app = new ServerFixture(); using var client = app.NewClient();
        client.DefaultRequestHeaders.Remove(header);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync("/api/actor", new { }, TestContext.Current.CancellationToken)).StatusCode);
    }

    [Fact]
    public async Task Bootstrap_rejects_non_json_and_reuses_existing_identity()
    {
        await using var app = new ServerFixture(); using var client = app.NewClient();
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await client.PostAsync("/api/actor", new StringContent("{}"), TestContext.Current.CancellationToken)).StatusCode);
        var actor = await app.CreateActorAsync();
        var reply = await actor.Client.PostAsJsonAsync("/api/actor", new { }, TestContext.Current.CancellationToken);
        var body = await reply.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>(TestContext.Current.CancellationToken);
        Assert.Equal(actor.ActorId, body.GetProperty("actorId").GetGuid());
        Assert.DoesNotContain(reply.Headers.TryGetValues("Set-Cookie", out var values) ? values : [], value => value.StartsWith("__Host-peerdrop=", StringComparison.Ordinal));
    }
}
