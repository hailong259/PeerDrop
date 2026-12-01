using System.Collections.Concurrent;
using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.Metrics.Testing;
using Microsoft.Extensions.Time.Testing;
using OpenTelemetry;
using OpenTelemetry.Metrics;
using OpenTelemetry.Trace;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class ObservabilityTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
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
    public async Task Observable_gauges_reflect_real_session_registry_and_connection_tracker_state()
    {
        await using var app = new ServerFixture();
        var meterFactory = app.Services.GetRequiredService<IMeterFactory>();

        using var sessionCollector = new MetricCollector<int>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.sessions.active");
        using var bindingCollector = new MetricCollector<int>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.bindings.active");

        sessionCollector.RecordObservableInstruments();
        bindingCollector.RecordObservableInstruments();
        Assert.Equal(0, sessionCollector.GetMeasurementSnapshot()[^1].Value);
        Assert.Equal(0, bindingCollector.GetMeasurementSnapshot()[^1].Value);

        var owner = await app.CreateActorAsync();
        var created = await owner.Client.PostAsJsonAsync("/api/sessions", new { }, Token);
        created.EnsureSuccessStatusCode();
        var reply = (await created.Content.ReadFromJsonAsync<CreateSessionReply>(Token))!;

        await using (var signalR = await SignalRTestClient.ConnectAsync(app, owner))
        {
            sessionCollector.RecordObservableInstruments();
            bindingCollector.RecordObservableInstruments();

            Assert.Equal(1, sessionCollector.GetMeasurementSnapshot()[^1].Value);
            Assert.Equal(1, bindingCollector.GetMeasurementSnapshot()[^1].Value);
        }

        // Explicitly close session and wait briefly for disconnect cleanup.
        var close = await owner.Client.PostAsJsonAsync($"/api/sessions/{reply.Session.SessionId}/close", new { }, Token);
        close.EnsureSuccessStatusCode();

        for (var i = 0; i < 40; i++)
        {
            sessionCollector.RecordObservableInstruments();
            bindingCollector.RecordObservableInstruments();
            if (sessionCollector.GetMeasurementSnapshot()[^1].Value == 0
                && bindingCollector.GetMeasurementSnapshot()[^1].Value == 0)
            {
                break;
            }
            await Task.Delay(25, Token);
        }

        Assert.Equal(0, sessionCollector.GetMeasurementSnapshot()[^1].Value);
        Assert.Equal(0, bindingCollector.GetMeasurementSnapshot()[^1].Value);
    }

    [Fact]
    public async Task Notification_timeout_increments_metric_across_try_notify_and_send_paths()
    {
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero));
        var services = new ServiceCollection().AddMetrics().BuildServiceProvider();
        var meterFactory = services.GetRequiredService<IMeterFactory>();
        using var metrics = new PeerDropMetrics(meterFactory);
        using var timeoutCollector = new MetricCollector<long>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.notifications.timeout");

        var actors = new ActorRegistry(clock);
        var sessions = new SessionRegistry(clock, new PairingCodeGenerator(), new SessionOptions());
        var tracker = new ConnectionTracker(
            new ThrowingOrBlockingHubContext(),
            actors,
            sessions,
            clock,
            new SignalingOptions { SendTimeout = TimeSpan.FromMilliseconds(50) },
            new LimitsOptions(),
            Microsoft.Extensions.Logging.Abstractions.NullLogger<ConnectionTracker>.Instance,
            metrics);

        var tryNotifyTask = tracker.TryNotifyAsync(ct => Task.Delay(Timeout.Infinite, ct), Token);
        clock.Advance(TimeSpan.FromMilliseconds(50));
        await tryNotifyTask;
        Assert.Single(timeoutCollector.GetMeasurementSnapshot());

        var sendTask = tracker.SendAsync(ct => Task.Delay(Timeout.Infinite, ct), Token);
        clock.Advance(TimeSpan.FromMilliseconds(50));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => sendTask);
        Assert.Equal(2, timeoutCollector.GetMeasurementSnapshot().Count);
    }

    [Fact]
    public async Task OpenTelemetry_exports_http_connections_metrics_and_filters_health_traces()
    {
        var exportedActivities = new ConcurrentQueue<Activity>();
        var exportedMetricNames = new ConcurrentQueue<string>();

        await using var baseApp = new ServerFixture();
        await using var app = baseApp.WithWebHostBuilder(builder =>
        {
            builder.ConfigureServices(services =>
            {
                services.ConfigureOpenTelemetryTracerProvider(tracer =>
                    tracer.AddProcessor(new SimpleActivityExportProcessor(new CollectingActivityExporter(exportedActivities))));
                services.ConfigureOpenTelemetryMeterProvider(meter =>
                    meter.AddReader(new PeriodicExportingMetricReader(new CollectingMetricExporter(exportedMetricNames))));
            });
        });

        using var client = app.CreateClient(new()
        {
            BaseAddress = new Uri(baseApp.ConfiguredOrigin),
            AllowAutoRedirect = false,
            HandleCookies = true
        });
        client.DefaultRequestHeaders.Add("Origin", baseApp.ConfiguredOrigin);
        client.DefaultRequestHeaders.Add("X-PeerDrop-Bootstrap", "1");

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/health/live", Token)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/health/ready", Token)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/health/diag", Token)).StatusCode);

        var actorResponse = await client.PostAsJsonAsync("/api/actor", new { }, Token);
        actorResponse.EnsureSuccessStatusCode();
        var reply = (await actorResponse.Content.ReadFromJsonAsync<ActorReply>(Token))!;
        var name = new Uri(baseApp.ConfiguredOrigin).Scheme == "https" ? "__Host-peerdrop" : "peerdrop-http";
        var allCookies = string.Join("; ", actorResponse.Headers.GetValues("Set-Cookie").Select(v => v.Split(';')[0]));

        await using (var signalR = await SignalRTestClient.ConnectAsync(
            baseApp,
            new TestActor(client, reply.ActorId, reply.CsrfToken, name, allCookies),
            app.Server.CreateHandler()))
        {
            // Just establish and cleanly close a SignalR connection so Microsoft.AspNetCore.Http.Connections records duration/active_connections.
        }

        app.Services.GetRequiredService<TracerProvider>().ForceFlush();
        app.Services.GetRequiredService<MeterProvider>().ForceFlush();

        var paths = exportedActivities
            .Select(a => a.GetTagItem("url.path")?.ToString() ?? a.DisplayName)
            .ToArray();
        Assert.Contains(paths, p => p.Contains("/api/actor", StringComparison.Ordinal));
        Assert.DoesNotContain(paths, p => p.Contains("/health/", StringComparison.Ordinal));
        Assert.Contains("signalr.server.active_connections", exportedMetricNames);
    }

    private sealed record ActorReply(Guid ActorId, string CsrfToken);

    private sealed class CollectingActivityExporter(ConcurrentQueue<Activity> activities) : BaseExporter<Activity>
    {
        public override ExportResult Export(in Batch<Activity> batch)
        {
            foreach (var activity in batch) activities.Enqueue(activity);
            return ExportResult.Success;
        }
    }

    private sealed class CollectingMetricExporter(ConcurrentQueue<string> metricNames) : BaseExporter<Metric>
    {
        public override ExportResult Export(in Batch<Metric> batch)
        {
            foreach (var metric in batch) metricNames.Enqueue(metric.Name);
            return ExportResult.Success;
        }
    }

    private sealed class ThrowingOrBlockingHubContext : Microsoft.AspNetCore.SignalR.IHubContext<PeerHub, IPeerClient>
    {
        public Microsoft.AspNetCore.SignalR.IHubClients<IPeerClient> Clients => throw new NotSupportedException();
        public Microsoft.AspNetCore.SignalR.IGroupManager Groups => throw new NotSupportedException();
    }
}
