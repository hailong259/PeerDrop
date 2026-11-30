using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Integration")]
public sealed class HealthEndpointTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Production_exposes_live_and_ready_and_hides_diag()
    {
        var configuredInstanceId = Guid.NewGuid();
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:InstanceId"] = configuredInstanceId.ToString();
        using var client = app.NewClient();

        using var diagResponse = await client.GetAsync("/health/diag", Token);
        Assert.Equal(HttpStatusCode.NotFound, diagResponse.StatusCode);

        using var liveResponse = await client.GetAsync("/health/live", Token);
        Assert.Equal(HttpStatusCode.OK, liveResponse.StatusCode);

        using var readyResponse = await client.GetAsync("/health/ready", Token);
        Assert.Equal(HttpStatusCode.OK, readyResponse.StatusCode);

        var body = await readyResponse.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("PeerDrop", body.GetProperty("service").GetString());
        Assert.Equal(configuredInstanceId, body.GetProperty("instanceId").GetGuid());
        Assert.Equal(2, body.EnumerateObject().Count());
    }

    [Theory]
    [InlineData("Development")]
    [InlineData("Testing")]
    public async Task Non_production_environments_expose_diag(string environmentName)
    {
        await using var app = new ServerFixture { EnvironmentName = environmentName };
        using var client = app.NewClient();

        using var diagResponse = await client.GetAsync("/health/diag", Token);
        Assert.Equal(HttpStatusCode.OK, diagResponse.StatusCode);
    }
}
