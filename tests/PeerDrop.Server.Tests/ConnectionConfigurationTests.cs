using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace PeerDrop.Server.Tests;
[Trait("Layer","Integration")]
public sealed class ConnectionConfigurationTests
{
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
        var error=Assert.Throws<InvalidOperationException>(()=>app.NewClient());
        Assert.Contains("STUN_ONLY",error.Message,StringComparison.Ordinal);
    }
}
