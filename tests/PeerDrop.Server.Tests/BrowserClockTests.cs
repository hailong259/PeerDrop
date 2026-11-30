using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class BrowserClockTests
{
    [Fact]
    public void Clock_offset_changes_utc_but_preserves_monotonic_timestamp_source()
    {
        var path = Path.GetTempFileName();
        try
        {
            File.WriteAllText(path, "0"); var source = new FixedClock(); var clock = new FileOffsetTimeProvider(path, source);
            Assert.Equal(source.GetUtcNow(), clock.GetUtcNow());
            File.WriteAllText(path, "3600"); Assert.Equal(source.GetUtcNow().AddHours(1), clock.GetUtcNow());
            Assert.Equal(123, clock.GetTimestamp()); Assert.Equal(1000, clock.TimestampFrequency);
        }
        finally { File.Delete(path); }
    }
    [Fact]
    public void Advancing_clock_expires_real_actor_and_session_registries()
    {
        var path = Path.GetTempFileName();
        try
        {
            File.WriteAllText(path, "0"); var clock = new FileOffsetTimeProvider(path, new FixedClock());
            var actors = new ActorRegistry(clock); var actor = actors.Create();
            var sessions = new SessionRegistry(clock, new PairingCodeGenerator(), new()); var session = sessions.Create(actor.Identity.ActorId);
            File.WriteAllText(path, "660"); var error = Assert.Throws<DomainException>(() => sessions.RequireMember(actor.Identity.ActorId, session.Session.SessionId));
            Assert.Equal("SESSION_EXPIRED", error.Code); Assert.NotNull(actors.Authenticate(actor.Value));
            File.WriteAllText(path, "90000"); Assert.Null(actors.Authenticate(actor.Value));
        }
        finally { File.Delete(path); }
    }
    [Theory]
    [InlineData("invalid")][InlineData("-1")][InlineData("604801")]
    public void Invalid_or_unbounded_clock_offset_is_rejected(string value)
    {
        var path = Path.GetTempFileName();
        try { File.WriteAllText(path, value); Assert.Throws<InvalidOperationException>(() => new FileOffsetTimeProvider(path)); }
        finally { File.Delete(path); }
    }
    private sealed class FixedClock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(2026, 11, 17, 0, 0, 0, TimeSpan.Zero);
        public override long GetTimestamp() => 123;
        public override long TimestampFrequency => 1000;
    }
}

[Trait("Layer", "Integration")]
public sealed class BrowserClockSecurityTests
{
    [Fact]
    public void Clock_file_configuration_is_rejected_outside_testing()
    {
        using var app = new ServerFixture(); app.ConfigurationOverrides["PeerDrop:TestClockFile"] = "unreachable-test-clock";
        using var production = app.WithWebHostBuilder(builder => builder.UseEnvironment("Production"));
        var error = Assert.Throws<OptionsValidationException>(() => production.CreateClient());
        Assert.Contains("TEST_CLOCK_REQUIRES_TESTING", error.Message, StringComparison.Ordinal);
    }
}
