using System.Net;
using System.Net.Http.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Features.Turn;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class OptionsValidationTests
{
    [Fact]
    public void LimitsOptionsValidator_rejects_non_positive_durations()
    {
        var validator = new LimitsOptionsValidator();
        var options = new LimitsOptions
        {
            ActorTtl = TimeSpan.Zero,
            RateWindow = TimeSpan.FromSeconds(-1),
            SweepInterval = TimeSpan.Zero
        };

        var result = validator.Validate(Options.DefaultName, options);
        Assert.True(result.Failed);
        Assert.Equal(3, result.Failures.Count());
    }

    [Fact]
    public void SessionOptionsValidator_rejects_non_positive_durations()
    {
        var validator = new SessionOptionsValidator();
        var options = new SessionOptions
        {
            InvitationTtl = TimeSpan.Zero,
            PendingTtl = TimeSpan.Zero,
            IdleTtl = TimeSpan.FromSeconds(-5),
            PairedIdleTtl = TimeSpan.Zero
        };

        var result = validator.Validate(Options.DefaultName, options);
        Assert.True(result.Failed);
        Assert.Equal(4, result.Failures.Count());
    }

    [Fact]
    public void SignalingOptionsValidator_rejects_non_positive_durations()
    {
        var validator = new SignalingOptionsValidator();
        var options = new SignalingOptions
        {
            SendTimeout = TimeSpan.Zero,
            PermitTtl = TimeSpan.FromSeconds(-1)
        };

        var result = validator.Validate(Options.DefaultName, options);
        Assert.True(result.Failed);
        Assert.Equal(2, result.Failures.Count());
    }

    [Fact]
    public void PeerDropOptionsValidator_rejects_invalid_stun_testclock_and_proxy()
    {
        var validator = new PeerDropOptionsValidator(new FakeHostEnvironment("Production"));
        var options = new PeerDropOptions
        {
            StunUrls = ["turn:relay.invalid"],
            TestClockFile = "clock.txt",
            TrustedProxies = ["not-an-ip"]
        };

        var result = validator.Validate(Options.DefaultName, options);
        Assert.True(result.Failed);
        Assert.Contains(result.Failures, f => f.Contains("TEST_CLOCK_REQUIRES_TESTING", StringComparison.Ordinal));
        Assert.Contains(result.Failures, f => f.Contains("STUN_ONLY", StringComparison.Ordinal));
        Assert.Contains(result.Failures, f => f.Contains("TrustedProxies", StringComparison.Ordinal));
    }

    [Fact]
    public void PeerDropOptionsValidator_accepts_cidr_ranges_in_trusted_proxies()
    {
        var validator = new PeerDropOptionsValidator(new FakeHostEnvironment("Production"));
        var options = new PeerDropOptions
        {
            TrustedProxies = ["10.0.0.0/8", "192.0.2.20", "fd00::/8"]
        };

        var result = validator.Validate(Options.DefaultName, options);
        Assert.True(result.Succeeded);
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
public sealed class OptionsStartupIntegrationTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("PeerDrop:Sessions:MaxSessions", "0")]
    [InlineData("PeerDrop:Sessions:IdleTtl", "-00:01:00")]
    [InlineData("PeerDrop:Limits:MaxActors", "-1")]
    [InlineData("PeerDrop:Limits:SweepInterval", "00:00:00")]
    [InlineData("PeerDrop:Signaling:MaxCandidates", "0")]
    [InlineData("PeerDrop:Turn:TtlSeconds", "10")]
    public async Task Invalid_configuration_fails_startup_immediately(string key, string value)
    {
        await using var app = new ServerFixture();
        app.ConfigurationOverrides[key] = value;

        Assert.Throws<OptionsValidationException>(() => app.NewClient());
    }

    [Fact]
    public async Task Legacy_turn_keys_map_via_post_configure_and_log_deprecation_warning()
    {
        await using var app = new ServerFixture();
        app.ConfigurationOverrides["PeerDrop:TurnServer"] = "turn.legacy.invalid";
        app.ConfigurationOverrides["PeerDrop:TurnSecret"] = "legacy-secret-for-testing";

        var actor = await app.CreateActorAsync();
        using var response = await actor.Client.GetAsync("/api/turn-credentials", Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var body = await response.Content.ReadFromJsonAsync<TurnCredentialsReply>(Token);
        Assert.NotNull(body);
        Assert.Contains("turn:turn.legacy.invalid:3478?transport=udp", body.Urls);
        Assert.Contains("deprecated", app.Logs.Text, StringComparison.OrdinalIgnoreCase);
    }

    private sealed record TurnCredentialsReply(string Username, string Credential, int TtlSeconds, string[] Urls);
}
