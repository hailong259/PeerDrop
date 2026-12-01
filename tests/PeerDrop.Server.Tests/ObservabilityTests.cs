using System.Diagnostics.Metrics;
using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.Metrics.Testing;
using Microsoft.Extensions.Logging.Abstractions;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class ObservabilityTests
{
    [Fact]
    public void MetricCollector_records_rate_limit_rejection_tagged_by_policy()
    {
        var services = new ServiceCollection().AddMetrics().BuildServiceProvider();
        var meterFactory = services.GetRequiredService<IMeterFactory>();
        using var metrics = new PeerDropMetrics(meterFactory);
        using var collector = new MetricCollector<long>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.ratelimit.rejected");

        metrics.RecordRateLimitRejected("actor-create");
        metrics.RecordRateLimitRejected("pairing");

        var measurements = collector.GetMeasurementSnapshot();
        Assert.Equal(2, measurements.Count);
        Assert.Contains(measurements, m => m.Value == 1 && Equals(m.Tags["policy"], "actor-create"));
        Assert.Contains(measurements, m => m.Value == 1 && Equals(m.Tags["policy"], "pairing"));
    }

    [Fact]
    public async Task Rate_limited_actor_create_endpoint_increments_peerdrop_ratelimit_rejected_metric()
    {
        await using var app = new ServerFixture
        {
            ConfigurationOverrides =
            {
                ["PeerDrop:Limits:ActorCreatePermitLimit"] = "1"
            }
        };

        var meterFactory = app.Services.GetRequiredService<IMeterFactory>();
        using var collector = new MetricCollector<long>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.ratelimit.rejected");

        var client = app.NewClient();
        var first = await client.PostAsJsonAsync("/api/actor", new { }, TestContext.Current.CancellationToken);
        first.EnsureSuccessStatusCode();

        var second = await client.PostAsJsonAsync("/api/actor", new { }, TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.TooManyRequests, second.StatusCode);

        var measurements = collector.GetMeasurementSnapshot();
        Assert.Contains(measurements, m => m.Value == 1 && Equals(m.Tags["policy"], "actor-create"));
    }

    [Fact]
    public async Task Observable_gauges_and_timeout_counter_record_runtime_state()
    {
        var services = new ServiceCollection().AddMetrics().BuildServiceProvider();
        var meterFactory = services.GetRequiredService<IMeterFactory>();
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero));
        using var metrics = new PeerDropMetrics(meterFactory);

        var actors = new ActorRegistry(clock);
        var sessions = new SessionRegistry(clock, new PairingCodeGenerator(), new SessionOptions());
        var actor = actors.Create();
        sessions.Create(actor.Identity.ActorId);

        metrics.ObserveActiveSessions(() => 1);
        metrics.ObserveActiveBindings(() => 2);
        metrics.RecordNotificationTimeout();

        using var sessionCollector = new MetricCollector<int>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.sessions.active");
        using var bindingCollector = new MetricCollector<int>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.bindings.active");
        using var timeoutCollector = new MetricCollector<long>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.notifications.timeout");

        sessionCollector.RecordObservableInstruments();
        bindingCollector.RecordObservableInstruments();

        Assert.Equal(1, Assert.Single(sessionCollector.GetMeasurementSnapshot()).Value);
        Assert.Equal(2, Assert.Single(bindingCollector.GetMeasurementSnapshot()).Value);
        Assert.Empty(timeoutCollector.GetMeasurementSnapshot()); // recorded before collector started

        metrics.RecordNotificationTimeout();
        Assert.Equal(1, Assert.Single(timeoutCollector.GetMeasurementSnapshot()).Value);
        await Task.CompletedTask;
    }
}
