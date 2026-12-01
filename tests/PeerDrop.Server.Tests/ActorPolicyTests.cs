using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class ActorPolicyTests
{
    [Fact]
    public void Capacity_is_bounded_and_expired_slots_are_reclaimed()
    {
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero)); var registry = new ActorRegistry(clock);
        var credentials = Enumerable.Range(0, 100).Select(_ => registry.Create()).ToArray();
        Assert.Equal(100, credentials.Select(c => c.Value).Distinct().Count());
        Assert.Equal("ACTOR_CAPACITY", Assert.Throws<DomainException>(() => registry.Create()).Code);
        Assert.All(credentials, issued => Assert.Equal(issued.Identity, registry.Authenticate(issued.Value)));
        clock.Advance(TimeSpan.FromHours(24));
        Assert.All(credentials, issued => Assert.Null(registry.Authenticate(issued.Value)));
        Assert.NotNull(registry.Authenticate(registry.Create().Value));
    }

    [Fact]
    public void Tampered_secret_and_expired_renewal_are_rejected()
    {
        var clock = new FakeTimeProvider(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero)); var registry = new ActorRegistry(clock);
        var issued = registry.Create();
        Assert.Matches("^[0-9a-f]{32}\\.[A-Za-z0-9_-]{43}$", issued.Value);
        Assert.Null(registry.Authenticate(issued.Value[..33] + new string('A', 43)));
        clock.Advance(TimeSpan.FromHours(24));
        Assert.Equal(401, Assert.Throws<DomainException>(() => registry.Renew(issued.Identity.ActorId, issued.Identity.CredentialId)).StatusCode);
    }
}
