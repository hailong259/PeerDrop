using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Net.Http.Headers;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Integration")]
public sealed class PublicOriginIntegrationTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("http", "peerdrop-http", "peerdrop-http-xsrf", "__Host-peerdrop")]
    [InlineData("https", "__Host-peerdrop", "__Host-peerdrop-xsrf", "peerdrop-http")]
    public async Task Production_origin_controls_cookies_and_signaling(
        string scheme, string actorName, string csrfName, string otherActorName)
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:PublicOrigin"] = scheme + "://localhost:8443";
        var actor = await app.CreateActorAsync();
        await using (var signaling = await SignalRTestClient.ConnectAsync(app, actor))
            Assert.Equal(Microsoft.AspNetCore.SignalR.Client.HubConnectionState.Connected, signaling.Connection.State);

        using var renewed = await actor.Client.PostAsJsonAsync("/api/actor/renew", new { }, Token);
        renewed.EnsureSuccessStatusCode();
        var cookies = SetCookieHeaderValue.ParseList(renewed.Headers.GetValues("Set-Cookie").ToList());
        var actorCookie = Assert.Single(cookies, c => c.Name.Value == actorName);
        var csrfCookie = SetCookieHeaderValue.Parse(actor.CookieHeader.Split("; ").Single(c => c.StartsWith(csrfName + "=", StringComparison.Ordinal)));
        Assert.False(string.IsNullOrEmpty(csrfCookie.Value.Value));
        Assert.Equal(scheme == "https", actorCookie.Secure);
        Assert.True(actorCookie.HttpOnly);
        Assert.Equal(Microsoft.Net.Http.Headers.SameSiteMode.Strict, actorCookie.SameSite);
        Assert.Equal("/", actorCookie.Path.Value);
        Assert.False(actorCookie.Domain.HasValue);
        var bootstrap = await app.NewClient().PostAsJsonAsync("/api/actor", new { }, Token);
        using (bootstrap)
        {
            var csrf = Assert.Single(SetCookieHeaderValue.ParseList(bootstrap.Headers.GetValues("Set-Cookie").ToList()), c => c.Name.Value == csrfName);
            Assert.Equal(scheme == "https", csrf.Secure);
            Assert.True(csrf.HttpOnly);
            Assert.Equal("/", csrf.Path.Value);
            Assert.Equal(Microsoft.Net.Http.Headers.SameSiteMode.Strict, csrf.SameSite);
            Assert.False(csrf.Domain.HasValue);
        }
        using var valid = await actor.Client.GetAsync("/api/actor", Token);
        Assert.Equal(HttpStatusCode.OK, valid.StatusCode);
        using var otherProfile = app.NewClient();
        otherProfile.DefaultRequestHeaders.Add("Cookie", otherActorName + "=" + actorCookie.Value.Value);
        Assert.Equal(HttpStatusCode.Unauthorized, (await otherProfile.GetAsync("/api/actor", Token)).StatusCode);
        actor.Client.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.Forbidden, (await actor.Client.PostAsJsonAsync("/api/sessions", new { }, Token)).StatusCode);
        actor.Client.DefaultRequestHeaders.Remove("Origin");
        actor.Client.DefaultRequestHeaders.Add("Origin", scheme + "://other.invalid:8443");
        Assert.Equal(HttpStatusCode.Forbidden, (await actor.Client.GetAsync("/api/actor", Token)).StatusCode);
    }

    [Fact]
    public async Task Https_proxy_preserves_public_scheme_only_for_trusted_address()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:TrustedProxies:0"] = "192.0.2.20";
        Task<HttpContext> Send(IPAddress proxy) => app.Server.SendAsync(context =>
        {
            context.Connection.RemoteIpAddress = proxy;
            context.Request.Method = "GET";
            context.Request.Path = "/api/actor";
            context.Request.Scheme = "http";
            context.Request.Host = new HostString("localhost:5173");
            context.Request.Headers["X-Forwarded-Proto"] = "https";
        }, Token);
        Assert.Equal(StatusCodes.Status401Unauthorized, (await Send(IPAddress.Parse("192.0.2.20"))).Response.StatusCode);
        Assert.Equal(StatusCodes.Status403Forbidden, (await Send(IPAddress.Parse("192.0.2.21"))).Response.StatusCode);
    }

    [Theory]
    [InlineData("ftp://localhost:5173")]
    [InlineData("https://localhost:5173/path")]
    [InlineData("https://localhost:5173/?code=AAAAA")]
    [InlineData("https://localhost:5173/#section")]
    [InlineData("https://user@localhost:5173/")]
    public async Task Origin_rejects_non_web_scheme_path_query_fragment_or_userinfo(string origin)
    {
        await using var app = new ServerFixture();
        app.ConfigurationOverrides["PeerDrop:PublicOrigin"] = origin;
        Assert.Throws<InvalidOperationException>(() => _ = app.Services);
    }
}
