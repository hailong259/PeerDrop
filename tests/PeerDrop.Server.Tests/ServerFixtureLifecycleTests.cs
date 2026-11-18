using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Harness")]
public sealed class ServerFixtureLifecycleTests
{
    [Fact]
    public async Task Cookie_fixture_clock_starts_at_current_wall_time()
    {
        var before = DateTimeOffset.UtcNow;
        await using var app = new ServerFixture();
        Assert.InRange(app.Clock.GetUtcNow(), before, DateTimeOffset.UtcNow);
        var actor = await app.CreateActorAsync();
        Assert.Equal(HttpStatusCode.OK, (await actor.Client.GetAsync("/api/actor", TestContext.Current.CancellationToken)).StatusCode);
    }

    [Fact]
    public async Task Two_server_fixtures_do_not_share_actors_or_clock()
    {
        await using var first = new ServerFixture();
        await using var second = new ServerFixture();
        var actor = await first.CreateActorAsync();
        using var otherClient = second.NewClient();
        otherClient.DefaultRequestHeaders.Add("Cookie", actor.Cookie);
        Assert.Equal(HttpStatusCode.Unauthorized, (await otherClient.GetAsync("/api/actor", TestContext.Current.CancellationToken)).StatusCode);
        var otherActor = await second.CreateActorAsync();
        first.Clock.Advance(TimeSpan.FromHours(24));
        Assert.Equal(HttpStatusCode.Unauthorized, (await actor.Client.GetAsync("/api/actor", TestContext.Current.CancellationToken)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await otherActor.Client.GetAsync("/api/actor", TestContext.Current.CancellationToken)).StatusCode);
    }

    [Fact]
    public async Task Dispose_stops_hosted_services()
    {
        var app = new ServerFixture();
        using var client = app.NewClient();
        var lifetime = app.Services.GetRequiredService<IHostApplicationLifetime>();
        var stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var registration = lifetime.ApplicationStopped.Register(() => stopped.TrySetResult());
        await app.DisposeAsync();
        await stopped.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await Assert.ThrowsAnyAsync<Exception>(() => client.GetAsync("/health/ready", TestContext.Current.CancellationToken));
    }
}
