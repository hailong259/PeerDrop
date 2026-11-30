using PeerDrop.Server.Features.Sessions;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class QuickPairTests
{
    [Fact]
    public void RequestJoin_auto_pairs_when_direct_join_enabled()
    {
        var clock = new ManualTimeProvider();
        var registry = new SessionRegistry(clock, new PairingCodeGenerator(), new SessionOptions());
        var ownerId = Guid.NewGuid();
        var guestId = Guid.NewGuid();

        var created = registry.Create(ownerId, "Owner Laptop", directJoin: true);
        Assert.True(created.Session.DirectJoin);

        var outcome = registry.RequestJoinOutcome(guestId, created.Invitation.Code, "127.0.0.1", "Guest Phone");
        Assert.Null(outcome.Request);
        Assert.NotNull(outcome.PairedSession);
        Assert.Equal("paired", outcome.PairedSession.State);
        Assert.Equal(guestId, outcome.PairedSession.GuestId);
    }
}
