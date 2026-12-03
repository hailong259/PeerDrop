using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Turn;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class TurnOptionsValidationTests
{
    [Fact]
    public void Production_allows_unconfigured_turn_secret()
    {
        var validator = new TurnOptionsValidator(new FakeHostEnvironment("Production"));
        var result = validator.Validate(Options.DefaultName, new TurnOptions());
        Assert.True(result.Succeeded);
    }

    [Fact]
    public void Production_rejects_default_short_and_localhost_turn_settings()
    {
        var validator = new TurnOptionsValidator(new FakeHostEnvironment("Production"));

        var weak = validator.Validate(Options.DefaultName, new TurnOptions
        {
            Server = "localhost",
            Secret = TurnOptionsValidator.InsecureDevelopmentSecret
        });
        Assert.True(weak.Failed);
        Assert.Contains(weak.Failures, f => f.Contains("insecure development default", StringComparison.Ordinal));
        Assert.Contains(weak.Failures, f => f.Contains("non-localhost", StringComparison.Ordinal));

        var shortSecret = validator.Validate(Options.DefaultName, new TurnOptions
        {
            Server = "turn.example.com",
            Secret = "too-short"
        });
        Assert.True(shortSecret.Failed);
        Assert.Contains(shortSecret.Failures, f => f.Contains("32 characters", StringComparison.Ordinal));
    }

    [Fact]
    public void Production_accepts_strong_secret_and_public_turn_server()
    {
        var validator = new TurnOptionsValidator(new FakeHostEnvironment("Production"));
        var result = validator.Validate(Options.DefaultName, new TurnOptions
        {
            Server = "turn.example.com",
            Secret = new string('a', 32)
        });
        Assert.True(result.Succeeded);
    }

    [Fact]
    public void Production_rejects_turn_with_no_enabled_transports()
    {
        var validator = new TurnOptionsValidator(new FakeHostEnvironment("Production"));
        var result = validator.Validate(Options.DefaultName, new TurnOptions
        {
            Server = "turn.example.com",
            Secret = new string('a', 32),
            EnableUdp = false,
            EnableTcp = false,
            EnableTls = false
        });
        Assert.True(result.Failed);
    }

    [Theory]
    [InlineData("bad server.example.com")]
    [InlineData("user@turn.example.com")]
    public void Production_rejects_turn_server_with_whitespace_or_at_sign(string server)
    {
        var validator = new TurnOptionsValidator(new FakeHostEnvironment("Production"));
        var result = validator.Validate(Options.DefaultName, new TurnOptions
        {
            Server = server,
            Secret = new string('a', 32)
        });
        Assert.True(result.Failed);
    }

    [Fact]
    public void Production_rejects_enable_tls_without_tls_port()
    {
        var validator = new TurnOptionsValidator(new FakeHostEnvironment("Production"));
        var result = validator.Validate(Options.DefaultName, new TurnOptions
        {
            Server = "turn.example.com",
            Secret = new string('a', 32),
            EnableTls = true,
            TlsPort = null
        });
        Assert.True(result.Failed);
    }

    private sealed class FakeHostEnvironment(string environmentName) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = environmentName;
        public string ApplicationName { get; set; } = "PeerDrop.Server";
        public string ContentRootPath { get; set; } = ".";
        public Microsoft.Extensions.FileProviders.IFileProvider ContentRootFileProvider { get; set; } = null!;
    }
}

[Trait("Layer", "Integration")]
public sealed class TurnProductionSecurityTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("turn.example.com", TurnOptionsValidator.InsecureDevelopmentSecret)]
    [InlineData("turn.example.com", "short-secret")]
    [InlineData("localhost", "0123456789abcdef0123456789abcdef")]
    [InlineData("127.0.0.1", "0123456789abcdef0123456789abcdef")]
    public async Task Production_fails_startup_when_turn_configuration_is_weak(string server, string secret)
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:Turn:Server"] = server;
        app.ConfigurationOverrides["PeerDrop:Turn:Secret"] = secret;

        Assert.Throws<OptionsValidationException>(() => app.NewClient());
    }

    [Fact]
    public async Task Production_without_turn_secret_starts_and_returns_404_turn_not_configured()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        var actor = await app.CreateActorAsync();

        using var response = await actor.Client.GetAsync("/api/turn-credentials", Token);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);

        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("TURN_NOT_CONFIGURED", body.GetProperty("code").GetString());
    }

    [Fact]
    public async Task Production_with_strong_turn_config_returns_credentials()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:Turn:Server"] = "turn.example.com";
        app.ConfigurationOverrides["PeerDrop:Turn:Secret"] = "0123456789abcdef0123456789abcdef";

        var actor = await app.CreateActorAsync();
        using var response = await actor.Client.GetAsync("/api/turn-credentials", Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Blank_turn_server_in_non_production_returns_404_turn_not_configured()
    {
        await using var app = new ServerFixture();
        app.ConfigurationOverrides["PeerDrop:Turn:Server"] = "";
        app.ConfigurationOverrides["PeerDrop:Turn:Secret"] = "local-dev-turn-secret";

        var actor = await app.CreateActorAsync();
        using var response = await actor.Client.GetAsync("/api/turn-credentials", Token);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);

        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("TURN_NOT_CONFIGURED", body.GetProperty("code").GetString());
    }

    [Fact]
    public async Task Turn_credentials_supports_custom_port_and_turns_tls_url()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:Turn:Server"] = "turn.example.com";
        app.ConfigurationOverrides["PeerDrop:Turn:Secret"] = "0123456789abcdef0123456789abcdef";
        app.ConfigurationOverrides["PeerDrop:Turn:Port"] = "13478";
        app.ConfigurationOverrides["PeerDrop:Turn:EnableTls"] = "true";
        app.ConfigurationOverrides["PeerDrop:Turn:TlsPort"] = "5349";

        var actor = await app.CreateActorAsync();
        using var response = await actor.Client.GetAsync("/api/turn-credentials", Token);
        response.EnsureSuccessStatusCode();

        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Token);
        var urls = body.GetProperty("urls").EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Contains("turn:turn.example.com:13478?transport=udp", urls);
        Assert.Contains("turn:turn.example.com:13478?transport=tcp", urls);
        Assert.Contains("turns:turn.example.com:5349?transport=tcp", urls);
    }

    [Fact]
    public async Task Turn_credentials_trims_server_whitespace()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:Turn:Server"] = " turn.example.com ";
        app.ConfigurationOverrides["PeerDrop:Turn:Secret"] = "0123456789abcdef0123456789abcdef";

        var actor = await app.CreateActorAsync();
        using var response = await actor.Client.GetAsync("/api/turn-credentials", Token);
        response.EnsureSuccessStatusCode();

        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Token);
        var urls = body.GetProperty("urls").EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Contains("turn:turn.example.com:3478?transport=udp", urls);
    }
}
