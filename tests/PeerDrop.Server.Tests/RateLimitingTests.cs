using System.Diagnostics.Metrics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.Metrics.Testing;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Extensions;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class RateLimitUnitTests
{
    [Fact]
    public void Join_rate_limit_by_ip_does_not_consume_global_budget()
    {
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero));
        var limits = Options.Create(new LimitsOptions
        {
            JoinPerIpPerMinute = 2,
            JoinPerActorPerMinute = 10,
            JoinGlobalPerMinute = 3
        });
        var registry = new SessionRegistry(clock, new PairingCodeGenerator(), Options.Create(new SessionOptions()), limits);
        var owner = Guid.NewGuid();
        var created = registry.Create(owner);

        // First IP exhausts its 2-attempt budget and hits IP rate limit 5 more times.
        for (var i = 0; i < 2; i++)
        {
            var err = Assert.Throws<DomainException>(() =>
                registry.RequestJoinOutcome(Guid.NewGuid(), "ZZZZZ", "198.51.100.10"));
            Assert.Equal("INVITATION_INVALID", err.Code);
        }

        for (var i = 0; i < 5; i++)
        {
            var limited = Assert.Throws<DomainException>(() =>
                registry.RequestJoinOutcome(Guid.NewGuid(), created.Invitation.Code, "198.51.100.10"));
            Assert.Equal("PAIRING_RATE_LIMITED", limited.Code);
        }

        // Different IP still has remaining global budget (3 - 2 = 1 left).
        var outcome = registry.RequestJoinOutcome(Guid.NewGuid(), created.Invitation.Code, "198.51.100.11");
        Assert.NotNull(outcome.Request);
    }

    [Fact]
    public void IPv6_addresses_normalize_to_slash_64_prefix()
    {
        var a = IPAddress.Parse("2001:db8:85a3:1::1");
        var b = IPAddress.Parse("2001:db8:85a3:1::dead:beef");
        var c = IPAddress.Parse("2001:db8:85a3:2::1");

        Assert.Equal(
            ServiceCollectionExtensions.FormatIpPartitionKey(a),
            ServiceCollectionExtensions.FormatIpPartitionKey(b));
        Assert.NotEqual(
            ServiceCollectionExtensions.FormatIpPartitionKey(a),
            ServiceCollectionExtensions.FormatIpPartitionKey(c));
    }

    [Fact]
    public void Valid_joins_consume_global_budget_so_valid_codes_are_rejected_once_exhausted()
    {
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero));
        var limits = Options.Create(new LimitsOptions
        {
            JoinPerIpPerMinute = 100,
            JoinPerActorPerMinute = 100,
            JoinGlobalPerMinute = 2
        });
        var registry = new SessionRegistry(clock, new PairingCodeGenerator(), Options.Create(new SessionOptions()), limits);
        var sessions = Enumerable.Range(0, 3).Select(_ => registry.Create(Guid.NewGuid())).ToArray();

        // Two successful joins with valid codes (distinct IPs and actors) must use up the global budget.
        Assert.NotNull(registry.RequestJoinOutcome(Guid.NewGuid(), sessions[0].Invitation.Code, "198.51.100.1").Request);
        Assert.NotNull(registry.RequestJoinOutcome(Guid.NewGuid(), sessions[1].Invitation.Code, "198.51.100.2").Request);

        // A third valid code from a fresh IP/actor is rejected: global is charged before code lookup,
        // so a 429 never reveals whether a guessed code is valid.
        var limited = Assert.Throws<DomainException>(() =>
            registry.RequestJoinOutcome(Guid.NewGuid(), sessions[2].Invitation.Code, "198.51.100.3"));
        Assert.Equal("PAIRING_RATE_LIMITED", limited.Code);
        Assert.Equal(429, limited.StatusCode);
    }

    [Fact]
    public void Global_join_exhaustion_logs_once_per_window_but_counts_every_rejection()
    {
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero));
        var limits = Options.Create(new LimitsOptions
        {
            JoinPerIpPerMinute = 100,
            JoinPerActorPerMinute = 100,
            JoinGlobalPerMinute = 1
        });
        var services = new ServiceCollection().AddMetrics().BuildServiceProvider();
        var meterFactory = services.GetRequiredService<IMeterFactory>();
        using var metrics = new PeerDropMetrics(meterFactory);
        using var collector = new MetricCollector<long>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.ratelimit.rejected");
        var logs = new TestLogCapture();
        using var loggerFactory = LoggerFactory.Create(b => b.AddProvider(logs).SetMinimumLevel(LogLevel.Warning));
        var registry = new SessionRegistry(
            clock,
            new PairingCodeGenerator(),
            Options.Create(new SessionOptions()),
            limits,
            metrics,
            loggerFactory.CreateLogger<SessionRegistry>());

        int GlobalRejections() => collector.GetMeasurementSnapshot()
            .Where(m => Equals(m.Tags["policy"], "pairing-global"))
            .Sum(m => (int)m.Value);
        int GlobalWarnings() => logs.Entries.Count(e =>
            e.Level == LogLevel.Warning && e.Message.Contains("global", StringComparison.OrdinalIgnoreCase));
        void Attempt(int i) => Assert.Throws<DomainException>(() =>
            registry.RequestJoinOutcome(Guid.NewGuid(), "ZZZZZ", $"198.51.100.{i}"));

        Attempt(1); // consumes the single global permit (INVITATION_INVALID)
        for (var i = 0; i < 10; i++)
        {
            var limited = Assert.Throws<DomainException>(() =>
                registry.RequestJoinOutcome(Guid.NewGuid(), "ZZZZZ", $"203.0.113.{i}"));
            Assert.Equal("PAIRING_RATE_LIMITED", limited.Code);
        }

        Assert.Equal(10, GlobalRejections());
        Assert.Equal(1, GlobalWarnings());

        clock.Advance(limits.Value.RateWindow + TimeSpan.FromSeconds(1));
        Attempt(2); // new window: consumes the refreshed permit
        var nextWindow = Assert.Throws<DomainException>(() =>
            registry.RequestJoinOutcome(Guid.NewGuid(), "ZZZZZ", "192.0.2.50"));
        Assert.Equal("PAIRING_RATE_LIMITED", nextWindow.Code);

        Assert.Equal(11, GlobalRejections());
        Assert.Equal(2, GlobalWarnings());
    }

    [Fact]
    public void Two_ipv6_addresses_in_same_slash_64_share_join_ip_budget_and_global_exhaustion_emits_warning_and_metric()
    {
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero));
        var limits = Options.Create(new LimitsOptions
        {
            JoinPerIpPerMinute = 2,
            JoinPerActorPerMinute = 10,
            JoinGlobalPerMinute = 3
        });
        var services = new ServiceCollection().AddMetrics().BuildServiceProvider();
        var meterFactory = services.GetRequiredService<IMeterFactory>();
        using var metrics = new PeerDropMetrics(meterFactory);
        using var collector = new MetricCollector<long>(meterFactory, PeerDropMetrics.MeterName, "peerdrop.ratelimit.rejected");
        var logs = new TestLogCapture();
        using var loggerFactory = LoggerFactory.Create(b => b.AddProvider(logs).SetMinimumLevel(LogLevel.Warning));

        var registry = new SessionRegistry(
            clock,
            new PairingCodeGenerator(),
            Options.Create(new SessionOptions()),
            limits,
            metrics,
            loggerFactory.CreateLogger<SessionRegistry>());

        var key1 = ServiceCollectionExtensions.FormatIpPartitionKey(IPAddress.Parse("2001:db8:cafe:1::10"));
        var key2 = ServiceCollectionExtensions.FormatIpPartitionKey(IPAddress.Parse("2001:db8:cafe:1::beef"));
        Assert.Equal(key1, key2);

        Assert.Equal("INVITATION_INVALID", Assert.Throws<DomainException>(() =>
            registry.RequestJoinOutcome(Guid.NewGuid(), "ZZZZZ", key1)).Code);
        Assert.Equal("INVITATION_INVALID", Assert.Throws<DomainException>(() =>
            registry.RequestJoinOutcome(Guid.NewGuid(), "ZZZZZ", key2)).Code);

        var ipLimited = Assert.Throws<DomainException>(() =>
            registry.RequestJoinOutcome(Guid.NewGuid(), "ZZZZZ", key2));
        Assert.Equal("PAIRING_RATE_LIMITED", ipLimited.Code);

        // Exhaust global budget using another /64 prefix.
        var otherKey = ServiceCollectionExtensions.FormatIpPartitionKey(IPAddress.Parse("2001:db8:cafe:2::1"));
        Assert.Equal("INVITATION_INVALID", Assert.Throws<DomainException>(() =>
            registry.RequestJoinOutcome(Guid.NewGuid(), "ZZZZZ", otherKey)).Code);

        var globalLimited = Assert.Throws<DomainException>(() =>
            registry.RequestJoinOutcome(Guid.NewGuid(), "ZZZZZ", otherKey));
        Assert.Equal("PAIRING_RATE_LIMITED", globalLimited.Code);
        Assert.Equal(429, globalLimited.StatusCode);

        var measurements = collector.GetMeasurementSnapshot();
        Assert.Contains(measurements, m => m.Value == 1 && Equals(m.Tags["policy"], "pairing-global"));
        Assert.Contains(logs.Entries, e => e.Level == LogLevel.Warning && e.Message.Contains("global", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void Unconnected_actors_are_reclaimed_after_unconnected_ttl()
    {
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero));
        var limits = Options.Create(new LimitsOptions
        {
            MaxActors = 2,
            UnconnectedActorTtl = TimeSpan.FromMinutes(2),
            ActorTtl = TimeSpan.FromHours(24)
        });
        var registry = new ActorRegistry(clock, limits);

        var connected = registry.Create();
        registry.MarkConnected(connected.Identity.ActorId);
        var unconnected = registry.Create();

        Assert.Throws<DomainException>(() => registry.Create());

        clock.Advance(TimeSpan.FromMinutes(2));
        var replacement = registry.Create();
        Assert.NotNull(registry.Authenticate(connected.Value));
        Assert.NotNull(registry.Authenticate(replacement.Value));
        Assert.NotEqual(unconnected.Identity.ActorId, replacement.Identity.ActorId);
    }

    [Fact]
    public void Unconnected_actors_remain_valid_after_ttl_when_capacity_is_below_threshold()
    {
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero));
        var limits = Options.Create(new LimitsOptions
        {
            MaxActors = 10,
            UnconnectedActorTtl = TimeSpan.FromMinutes(2),
            ActorTtl = TimeSpan.FromHours(24)
        });
        var registry = new ActorRegistry(clock, limits);

        var staleUnconnected = registry.Create();

        // Advance past UnconnectedActorTtl (2m) while only 1/10 (10%) capacity is used (< 80%).
        clock.Advance(TimeSpan.FromMinutes(2));
        var second = registry.Create();
        Assert.NotNull(registry.Authenticate(staleUnconnected.Value));
        Assert.NotNull(registry.Authenticate(second.Value));

        // Fill up to 8/10 (80%) with connected actors, then Create() should reclaim stale unconnected actors.
        registry.MarkConnected(second.Identity.ActorId);
        for (var i = 0; i < 6; i++)
        {
            var c = registry.Create();
            registry.MarkConnected(c.Identity.ActorId);
        }

        var next = registry.Create();
        Assert.NotNull(registry.Authenticate(next.Value));
        Assert.Null(registry.Authenticate(staleUnconnected.Value));
    }
}

[Trait("Layer", "Integration")]
public sealed class RateLimitingIntegrationTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Actor_create_is_rate_limited_per_ip_with_retry_after_and_ipv6_prefix()
    {
        await using var app = new ServerFixture();
        app.ConfigurationOverrides["PeerDrop:Limits:ActorCreatePermitLimit"] = "2";

        using var ip1 = app.NewClient();
        ip1.DefaultRequestHeaders.Add("X-Test-Remote-IP", "2001:db8:1:2::1");
        Assert.Equal(HttpStatusCode.OK, (await ip1.PostAsJsonAsync("/api/actor", new { }, Token)).StatusCode);

        using var ip1SamePrefix = app.NewClient();
        ip1SamePrefix.DefaultRequestHeaders.Add("X-Test-Remote-IP", "2001:db8:1:2::99");
        Assert.Equal(HttpStatusCode.OK, (await ip1SamePrefix.PostAsJsonAsync("/api/actor", new { }, Token)).StatusCode);

        using var limited = await ip1SamePrefix.PostAsJsonAsync("/api/actor", new { }, Token);
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
        Assert.True(limited.Headers.TryGetValues("Retry-After", out _));
        var body = await limited.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("RATE_LIMITED", body.GetProperty("code").GetString());

        using var otherPrefix = app.NewClient();
        otherPrefix.DefaultRequestHeaders.Add("X-Test-Remote-IP", "2001:db8:1:3::1");
        Assert.Equal(HttpStatusCode.OK, (await otherPrefix.PostAsJsonAsync("/api/actor", new { }, Token)).StatusCode);
    }

    [Fact]
    public async Task Pairing_requests_are_rate_limited_per_ip()
    {
        await using var app = new ServerFixture();
        app.ConfigurationOverrides["PeerDrop:Limits:PairingPermitLimit"] = "2";

        var owner = await app.CreateActorAsync();
        var create = await owner.Client.PostAsJsonAsync("/api/sessions", new { }, Token);
        create.EnsureSuccessStatusCode();
        var session = (await create.Content.ReadFromJsonAsync<CreateSessionReply>(Token))!;

        var guestA = await app.CreateActorAsync();
        guestA.Client.DefaultRequestHeaders.Add("X-Test-Remote-IP", "192.0.2.10");
        Assert.Equal(HttpStatusCode.BadRequest, (await guestA.Client.PostAsJsonAsync("/api/join-requests", new { code = "ZZZZZ" }, Token)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await guestA.Client.PostAsJsonAsync("/api/join-requests", new { code = "ZZZZZ" }, Token)).StatusCode);

        using var limited = await guestA.Client.PostAsJsonAsync("/api/join-requests", new { code = session.Invitation.Code }, Token);
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
        Assert.True(limited.Headers.TryGetValues("Retry-After", out _));
        var body = await limited.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("RATE_LIMITED", body.GetProperty("code").GetString());

        var guestB = await app.CreateActorAsync();
        guestB.Client.DefaultRequestHeaders.Add("X-Test-Remote-IP", "192.0.2.11");
        using var allowed = await guestB.Client.PostAsJsonAsync("/api/join-requests", new { code = session.Invitation.Code }, Token);
        Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
    }

    [Fact]
    public async Task Turn_credentials_are_rate_limited_per_actor()
    {
        await using var app = new ServerFixture();
        app.ConfigurationOverrides["PeerDrop:Limits:TurnCredentialsPermitLimit"] = "2";
        app.ConfigurationOverrides["PeerDrop:Turn:Server"] = "turn.example.com";
        app.ConfigurationOverrides["PeerDrop:Turn:Secret"] = "0123456789abcdef0123456789abcdef";

        var actor1 = await app.CreateActorAsync();
        var actor2 = await app.CreateActorAsync();

        Assert.Equal(HttpStatusCode.OK, (await actor1.Client.GetAsync("/api/turn-credentials", Token)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await actor1.Client.GetAsync("/api/turn-credentials", Token)).StatusCode);

        using var limited = await actor1.Client.GetAsync("/api/turn-credentials", Token);
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
        var body = await limited.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("RATE_LIMITED", body.GetProperty("code").GetString());

        Assert.Equal(HttpStatusCode.OK, (await actor2.Client.GetAsync("/api/turn-credentials", Token)).StatusCode);
    }

    [Fact]
    public async Task Join_requests_normalize_ipv6_to_slash_64_for_registry_ip_budget()
    {
        await using var app = new ServerFixture();
        app.ConfigurationOverrides["PeerDrop:Limits:PairingPermitLimit"] = "100";
        app.ConfigurationOverrides["PeerDrop:Limits:JoinPerIpPerMinute"] = "2";
        app.ConfigurationOverrides["PeerDrop:Limits:JoinPerActorPerMinute"] = "100";
        app.ConfigurationOverrides["PeerDrop:Limits:JoinGlobalPerMinute"] = "100";

        var owner = await app.CreateActorAsync();
        var create = await owner.Client.PostAsJsonAsync("/api/sessions", new { }, Token);
        create.EnsureSuccessStatusCode();
        var session = (await create.Content.ReadFromJsonAsync<CreateSessionReply>(Token))!;

        var guest1 = await app.CreateActorAsync();
        guest1.Client.DefaultRequestHeaders.Add("X-Test-Remote-IP", "2001:db8:aaaa:1::1");
        Assert.Equal(HttpStatusCode.BadRequest, (await guest1.Client.PostAsJsonAsync("/api/join-requests", new { code = "ZZZZZ" }, Token)).StatusCode);

        var guest2 = await app.CreateActorAsync();
        guest2.Client.DefaultRequestHeaders.Add("X-Test-Remote-IP", "2001:db8:aaaa:1::2");
        Assert.Equal(HttpStatusCode.BadRequest, (await guest2.Client.PostAsJsonAsync("/api/join-requests", new { code = "ZZZZZ" }, Token)).StatusCode);

        var guest3 = await app.CreateActorAsync();
        guest3.Client.DefaultRequestHeaders.Add("X-Test-Remote-IP", "2001:db8:aaaa:1::3");
        using var limited = await guest3.Client.PostAsJsonAsync("/api/join-requests", new { code = session.Invitation.Code }, Token);
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
        var body = await limited.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("PAIRING_RATE_LIMITED", body.GetProperty("code").GetString());

        var otherSubnetGuest = await app.CreateActorAsync();
        otherSubnetGuest.Client.DefaultRequestHeaders.Add("X-Test-Remote-IP", "2001:db8:aaaa:2::1");
        using var allowed = await otherSubnetGuest.Client.PostAsJsonAsync("/api/join-requests", new { code = session.Invitation.Code }, Token);
        Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
    }

    [Fact]
    public async Task X_Test_Remote_IP_header_is_ignored_in_production()
    {
        await using var app = new ServerFixture { EnvironmentName = "Production" };
        app.ConfigurationOverrides["PeerDrop:Limits:ActorCreatePermitLimit"] = "1";

        using var client1 = app.NewClient();
        client1.DefaultRequestHeaders.Add("X-Test-Remote-IP", "198.51.100.1");
        Assert.Equal(HttpStatusCode.OK, (await client1.PostAsJsonAsync("/api/actor", new { }, Token)).StatusCode);

        using var client2 = app.NewClient();
        client2.DefaultRequestHeaders.Add("X-Test-Remote-IP", "198.51.100.2");
        using var limited = await client2.PostAsJsonAsync("/api/actor", new { }, Token);
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
    }
}
