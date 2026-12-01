using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Security;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Integration")]
public sealed class SecurityHeadersTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("http://localhost:8080", "ws://localhost:8080", false)]
    [InlineData("https://drop.example.com", "wss://drop.example.com", true)]
    public async Task Security_headers_cover_root_static_files_and_api_with_conditional_hsts(
        string origin,
        string expectedWsOrigin,
        bool expectHsts)
    {
        var webRoot = Path.Combine(Path.GetTempPath(), "peerdrop-headers-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(webRoot);
        await File.WriteAllTextAsync(Path.Combine(webRoot, "index.html"), "<!doctype html><html></html>", Token);
        await File.WriteAllTextAsync(Path.Combine(webRoot, "app.js"), "console.log('ok');", Token);

        try
        {
            await using var app = new ServerFixture { EnvironmentName = "Production" };
            app.ConfigurationOverrides["PeerDrop:PublicOrigin"] = origin;
            await using var factory = app.WithWebHostBuilder(builder => builder.UseWebRoot(webRoot));

            using var client = factory.CreateClient(new WebApplicationFactoryClientOptions
            {
                BaseAddress = new Uri(origin),
                AllowAutoRedirect = false,
                HandleCookies = true
            });
            client.DefaultRequestHeaders.Add("Origin", origin);
            client.DefaultRequestHeaders.Add("X-PeerDrop-Bootstrap", "1");

            foreach (var path in new[] { "/", "/app.js", "/health/ready" })
            {
                using var response = await client.GetAsync(path, Token);
                Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                AssertSecurityHeaders(response, expectedWsOrigin, expectHsts);
            }

            using var apiResponse = await client.PostAsJsonAsync("/api/actor", new { }, Token);
            Assert.Equal(HttpStatusCode.OK, apiResponse.StatusCode);
            AssertSecurityHeaders(apiResponse, expectedWsOrigin, expectHsts);
        }
        finally
        {
            if (Directory.Exists(webRoot))
            {
                Directory.Delete(webRoot, recursive: true);
            }
        }
    }

    [Fact]
    public async Task Hsts_max_age_is_configurable_and_never_includes_preload()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:PublicOrigin"] = "https://drop.example.com";
        app.ConfigurationOverrides["PeerDrop:Security:HstsMaxAge"] = "7.00:00:00";

        using var client = app.NewClient();
        using var response = await client.GetAsync("/health/live", Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var hsts = Assert.Single(response.Headers.GetValues("Strict-Transport-Security"));
        Assert.Equal("max-age=604800", hsts);
        Assert.DoesNotContain("preload", hsts, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Security_headers_are_preserved_on_domain_exception_responses()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:PublicOrigin"] = "https://drop.example.com";

        var actor = await app.CreateActorAsync();
        using var invalidJoin = await actor.Client.PostAsJsonAsync("/api/join-requests", new { code = "BADCD" }, Token);
        Assert.Equal(HttpStatusCode.BadRequest, invalidJoin.StatusCode);
        AssertSecurityHeaders(invalidJoin, "wss://drop.example.com", expectHsts: true);

        using var badOriginClient = app.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://drop.example.com"),
            AllowAutoRedirect = false
        });
        badOriginClient.DefaultRequestHeaders.Add("Origin", "https://evil.example.com");
        badOriginClient.DefaultRequestHeaders.Add("X-PeerDrop-Bootstrap", "1");
        using var originRejected = await badOriginClient.PostAsJsonAsync("/api/actor", new { }, Token);
        Assert.Equal(HttpStatusCode.Forbidden, originRejected.StatusCode);
        AssertSecurityHeaders(originRejected, "wss://drop.example.com", expectHsts: true);
    }

    [Fact]
    public async Task Security_headers_are_preserved_on_unhandled_500_responses_after_response_clear()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:PublicOrigin"] = "https://drop.example.com";
        await using var factory = app.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<PairingCodeGenerator>();
                services.AddSingleton<PairingCodeGenerator, ThrowingPairingCodeGenerator>();
            }));

        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://drop.example.com"),
            AllowAutoRedirect = false,
            HandleCookies = true
        });
        client.DefaultRequestHeaders.Add("Origin", "https://drop.example.com");
        client.DefaultRequestHeaders.Add("X-PeerDrop-Bootstrap", "1");

        using var actorRes = await client.PostAsJsonAsync("/api/actor", new { }, Token);
        actorRes.EnsureSuccessStatusCode();
        var actor = (await actorRes.Content.ReadFromJsonAsync<ActorDto>(Token))!;
        client.DefaultRequestHeaders.Add("X-CSRF-TOKEN", actor.CsrfToken);

        using var response = await client.PostAsJsonAsync("/api/sessions", new { }, Token);
        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        AssertSecurityHeaders(response, "wss://drop.example.com", expectHsts: true);
    }

    [Fact]
    public async Task Security_headers_are_preserved_on_rate_limited_429_responses()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:PublicOrigin"] = "https://drop.example.com";
        app.ConfigurationOverrides["PeerDrop:Limits:ActorCreatePermitLimit"] = "1";

        using var client = app.NewClient();
        using var first = await client.PostAsJsonAsync("/api/actor", new { }, Token);
        first.EnsureSuccessStatusCode();

        using var second = await client.PostAsJsonAsync("/api/actor", new { }, Token);
        Assert.Equal(HttpStatusCode.TooManyRequests, second.StatusCode);
        AssertSecurityHeaders(second, "wss://drop.example.com", expectHsts: true);
    }

    [Fact]
    public async Task OnStarting_callback_survives_explicit_response_clear()
    {
        using var host = await new HostBuilder()
            .ConfigureWebHost(webBuilder =>
            {
                webBuilder.UseTestServer();
                webBuilder.ConfigureServices(services =>
                {
                    services.AddSingleton(PublicOrigin.Parse("https://drop.example.com"));
                    services.AddSingleton(Options.Create(new SecurityHeadersOptions()));
                });
                webBuilder.Configure(app =>
                {
                    app.UseMiddleware<SecurityHeaders>();
                    app.Run(async context =>
                    {
                        context.Response.Headers["X-Pre-Clear"] = "stale";
                        context.Response.Clear();
                        context.Response.StatusCode = StatusCodes.Status418ImATeapot;
                        await context.Response.WriteAsync("cleared", Token);
                    });
                });
            })
            .StartAsync(Token);

        using var client = host.GetTestClient();
        using var response = await client.GetAsync("/", Token);
        Assert.Equal((HttpStatusCode)418, response.StatusCode);
        Assert.False(response.Headers.Contains("X-Pre-Clear"));
        AssertSecurityHeaders(response, "wss://drop.example.com", expectHsts: true);
    }

    private sealed class ThrowingPairingCodeGenerator : PairingCodeGenerator
    {
        public override string Generate() => throw new InvalidOperationException("Simulated failure");
    }

    private sealed record ActorDto(Guid ActorId, string CsrfToken);

    private static void AssertSecurityHeaders(HttpResponseMessage response, string expectedWsOrigin, bool expectHsts)
    {
        var csp = Assert.Single(response.Headers.GetValues("Content-Security-Policy"));
        Assert.Contains("default-src 'self'", csp, StringComparison.Ordinal);
        Assert.Contains("script-src 'self'", csp, StringComparison.Ordinal);
        Assert.Contains("style-src 'self'", csp, StringComparison.Ordinal);
        Assert.Contains("img-src 'self' blob: data:", csp, StringComparison.Ordinal);
        Assert.Contains("media-src blob:", csp, StringComparison.Ordinal);
        Assert.Contains("frame-src blob:", csp, StringComparison.Ordinal);
        Assert.Contains("worker-src 'self'", csp, StringComparison.Ordinal);
        Assert.Contains("object-src 'none'", csp, StringComparison.Ordinal);
        Assert.Contains("base-uri 'none'", csp, StringComparison.Ordinal);
        Assert.Contains("frame-ancestors 'none'", csp, StringComparison.Ordinal);
        Assert.Contains("form-action 'self'", csp, StringComparison.Ordinal);
        Assert.Contains($"connect-src 'self' {expectedWsOrigin}", csp, StringComparison.Ordinal);

        Assert.Equal("nosniff", Assert.Single(response.Headers.GetValues("X-Content-Type-Options")));
        Assert.Equal("no-referrer", Assert.Single(response.Headers.GetValues("Referrer-Policy")));
        Assert.Equal(
            "camera=(self), screen-wake-lock=(self), clipboard-write=(self), geolocation=()",
            Assert.Single(response.Headers.GetValues("Permissions-Policy")));
        Assert.Equal("same-origin", Assert.Single(response.Headers.GetValues("Cross-Origin-Opener-Policy")));

        if (expectHsts)
        {
            var hsts = Assert.Single(response.Headers.GetValues("Strict-Transport-Security"));
            Assert.Equal("max-age=86400", hsts);
            Assert.DoesNotContain("preload", hsts, StringComparison.OrdinalIgnoreCase);
        }
        else
        {
            Assert.False(response.Headers.Contains("Strict-Transport-Security"));
        }
    }
}
