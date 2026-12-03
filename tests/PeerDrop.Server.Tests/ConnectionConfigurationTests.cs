using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Sessions;

namespace PeerDrop.Server.Tests;
[Trait("Layer","Integration")]
public sealed class ConnectionConfigurationTests
{
    [Fact]
    public async Task Signalr_and_session_timeouts_support_long_lived_connections_and_config_overrides()
    {
        await using var app = new ServerFixture();
        app.ConfigurationOverrides["PeerDrop:Sessions:PairedIdleTtl"] = "04:00:00";
        var hubOptions = app.Services.GetRequiredService<IOptions<HubOptions>>().Value;
        var sessionOptions = app.Services.GetRequiredService<IOptions<SessionOptions>>().Value;
        Assert.Equal(TimeSpan.FromSeconds(15), hubOptions.KeepAliveInterval);
        Assert.Equal(TimeSpan.FromSeconds(90), hubOptions.ClientTimeoutInterval);
        Assert.Equal(TimeSpan.FromHours(4), sessionOptions.PairedIdleTtl);
    }

    [Fact]
    public async Task Connection_configuration_is_authenticated_and_stun_only()
    {
        await using var app=new ServerFixture();app.ConfigurationOverrides["PeerDrop:StunUrls:0"]="stun:example.invalid:3478";
        using var anonymous=app.NewClient();
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync("/api/connection-config",TestContext.Current.CancellationToken)).StatusCode);
        var actor=await app.CreateActorAsync();
        var response=await actor.Client.GetAsync("/api/connection-config",TestContext.Current.CancellationToken);response.EnsureSuccessStatusCode();
        var body=await response.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken);
        Assert.Equal("all",body.GetProperty("iceTransportPolicy").GetString());
        Assert.Equal("stun:example.invalid:3478",body.GetProperty("iceServers")[0].GetProperty("urls")[0].GetString());
    }
    [Theory]
    [InlineData("turn:relay.invalid")][InlineData("turns:relay.invalid")][InlineData("https://relay.invalid")]
    public async Task Non_stun_configuration_fails_startup(string url)
    {
        await using var app=new ServerFixture();app.ConfigurationOverrides["PeerDrop:StunUrls:0"]=url;
        var error=Assert.Throws<OptionsValidationException>(()=>app.NewClient());
        Assert.Contains("STUN_ONLY",error.Message,StringComparison.Ordinal);
    }

    [Fact]
    public async Task Connection_config_derives_stun_from_turn_server_only_when_stun_urls_empty_and_turn_configured()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:Turn:Server"] = "turn.example.com";
        app.ConfigurationOverrides["PeerDrop:Turn:Secret"] = "0123456789abcdef0123456789abcdef";
        app.ConfigurationOverrides["PeerDrop:Turn:Port"] = "3478";

        var actor = await app.CreateActorAsync();
        var body = await actor.Client.GetFromJsonAsync<JsonElement>("/api/connection-config", TestContext.Current.CancellationToken);
        var iceServers = body.GetProperty("iceServers").EnumerateArray().ToArray();
        Assert.Single(iceServers);
        Assert.Equal("stun:turn.example.com:3478", iceServers[0].GetProperty("urls")[0].GetString());
    }

    [Fact]
    public async Task Connection_config_does_not_override_explicit_stun_urls_when_turn_configured()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:StunUrls:0"] = "stun:explicit.example.com:3478";
        app.ConfigurationOverrides["PeerDrop:Turn:Server"] = "turn.example.com";
        app.ConfigurationOverrides["PeerDrop:Turn:Secret"] = "0123456789abcdef0123456789abcdef";

        var actor = await app.CreateActorAsync();
        var body = await actor.Client.GetFromJsonAsync<JsonElement>("/api/connection-config", TestContext.Current.CancellationToken);
        var iceServers = body.GetProperty("iceServers").EnumerateArray().ToArray();
        Assert.Single(iceServers);
        Assert.Equal("stun:explicit.example.com:3478", iceServers[0].GetProperty("urls")[0].GetString());
    }

    [Fact]
    public async Task Connection_config_does_not_derive_stun_from_default_localhost_turn_without_secret()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        var actor = await app.CreateActorAsync();
        var body = await actor.Client.GetFromJsonAsync<JsonElement>("/api/connection-config", TestContext.Current.CancellationToken);
        Assert.Empty(body.GetProperty("iceServers").EnumerateArray());
    }
}
