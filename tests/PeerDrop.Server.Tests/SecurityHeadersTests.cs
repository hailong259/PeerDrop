using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;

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
