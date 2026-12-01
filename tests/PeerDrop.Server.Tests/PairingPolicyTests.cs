using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class PairingPolicyTests
{
    private readonly FakeTimeProvider clock = new(new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero));
    private SessionRegistry Registry(PairingCodeGenerator? codes = null) => new(clock, codes ?? new PairingCodeGenerator(), new());

    [Fact]
    public void Code_is_exactly_five_crockford_base32_characters()
    {
        var registry = Registry();
        for (var i = 0; i < 100; i++) Assert.Matches("^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$", registry.Create(Guid.NewGuid()).Invitation.Code);
    }

    [Fact]
    public void Collision_regenerates_without_reassigning_existing_code()
    {
        var registry = Registry(new SequenceCodes("AAAAA", "AAAAA", "BBBBB"));
        var first = registry.Create(Guid.NewGuid()); var second = registry.Create(Guid.NewGuid());
        Assert.Equal("BBBBB", second.Invitation.Code);
        Assert.Equal(first.Session.SessionId, registry.RequestJoin(Guid.NewGuid(), "AAAAA").SessionId);
    }

    [Fact]
    public void Invitation_expires_at_ten_minutes()
    {
        var registry = Registry(); var session = registry.Create(Guid.NewGuid());
        Assert.Equal(clock.GetUtcNow().AddMinutes(10), session.Invitation.ExpiresAt);
        clock.Advance(TimeSpan.FromMinutes(10));
        Assert.Throws<DomainException>(() => registry.RequestJoin(Guid.NewGuid(), session.Invitation.Code));
    }

    [Fact]
    public void Pending_expires_at_sixty_seconds_and_cap_is_three()
    {
        var registry = Registry(); var owner = Guid.NewGuid(); var created = registry.Create(owner);
        var requests = Enumerable.Range(0, 3).Select(_ => registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code)).ToArray();
        Assert.Equal("PENDING_CAPACITY", Assert.Throws<DomainException>(() => registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code)).Code);
        clock.Advance(TimeSpan.FromSeconds(60));
        Assert.Throws<DomainException>(() => registry.Approve(owner, created.Session.SessionId, requests[0].RequestId));
        Assert.NotNull(registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code));
    }

    [Fact]
    public async Task Concurrent_approvals_accept_only_one_guest()
    {
        var registry = Registry(); var owner = Guid.NewGuid(); var created = registry.Create(owner);
        var requests = Enumerable.Range(0, 2).Select(_ => registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code)).ToArray();
        var results = await Task.WhenAll(requests.Select(request => Task.Run(() =>
        {
            try { registry.Approve(owner, created.Session.SessionId, request.RequestId); return true; }
            catch (DomainException) { return false; }
        }, TestContext.Current.CancellationToken)));
        Assert.Single(results, result => result);
        var paired = registry.RequirePaired(owner, created.Session.SessionId);
        Assert.Contains(paired.GuestId!.Value, requests.Select(r => r.GuestId));
        Assert.Throws<DomainException>(() => registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code));
    }

    [Fact]
    public void Guest_cannot_approve()
    {
        var registry = Registry(); var created = registry.Create(Guid.NewGuid());
        var request = registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code);
        Assert.Equal(403, Assert.Throws<DomainException>(() => registry.Approve(request.GuestId, request.SessionId, request.RequestId)).StatusCode);
    }

    [Fact]
    public void Third_peer_never_obtains_membership()
    {
        var registry = Registry(); var owner = Guid.NewGuid(); var created = registry.Create(owner);
        var request = registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code);
        registry.Approve(owner, request.SessionId, request.RequestId);
        Assert.Equal(request.GuestId, registry.RequirePaired(request.GuestId, request.SessionId).GuestId);
        Assert.Equal(403, Assert.Throws<DomainException>(() => registry.RequirePaired(Guid.NewGuid(), request.SessionId)).StatusCode);
    }

    [Fact]
    public void Pairing_rate_limits_and_process_caps_are_bounded()
    {
        var registry = Registry(); var owner = Guid.NewGuid(); var created = registry.Create(owner);
        for (var i = 0; i < 5; i++) Assert.Throws<DomainException>(() => registry.RequestJoin(Guid.NewGuid(), "invalid", "shared-ip"));
        Assert.Equal(429, Assert.Throws<DomainException>(() => registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code, "shared-ip")).StatusCode);
        clock.Advance(TimeSpan.FromMinutes(1));
        Assert.NotNull(registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code, "shared-ip"));
        for (var i = 1; i < 100; i++) registry.Create(Guid.NewGuid());
        Assert.Equal(429, Assert.Throws<DomainException>(() => registry.Create(Guid.NewGuid())).StatusCode);
        clock.Advance(TimeSpan.FromMinutes(10)); registry.SweepExpired();
        Assert.NotNull(registry.Create(Guid.NewGuid()));
    }

    [Theory]
    [InlineData("OOOOO")][InlineData("IIIII")][InlineData("AAAA-AA")][InlineData("AAAA")]
    public void Invalid_alphabet_and_length_are_rejected(string code)
    {
        var registry = Registry();
        Assert.Equal(400, Assert.Throws<DomainException>(() => registry.RequestJoin(Guid.NewGuid(), code)).StatusCode);
    }

    [Fact]
    public void Refresh_retires_old_code_and_normalizes_typed_code()
    {
        var registry = Registry(); var owner = Guid.NewGuid(); var created = registry.Create(owner);
        var invitation = registry.RefreshInvitation(owner, created.Session.SessionId);
        Assert.NotEqual(created.Invitation.Code, invitation.Code);
        Assert.Throws<DomainException>(() => registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code));
        Assert.Equal(created.Session.SessionId, registry.RequestJoin(Guid.NewGuid(), " " + invitation.Code.ToLowerInvariant() + " ").SessionId);
    }

    private sealed class SequenceCodes(params string[] values) : PairingCodeGenerator
    {
        private readonly Queue<string> queue = new(values);
        public override string Generate() => queue.Dequeue();
    }

    [Fact]
    public void Closing_old_paired_session_does_not_retire_reused_code()
    {
        var registry = Registry(new SequenceCodes("AAAAA", "AAAAA")); var owner = Guid.NewGuid();
        var first = registry.Create(owner);
        var request = registry.RequestJoin(Guid.NewGuid(), first.Invitation.Code);
        registry.Approve(owner, first.Session.SessionId, request.RequestId);
        var replacement = registry.Create(Guid.NewGuid());
        registry.Close(owner, first.Session.SessionId);
        Assert.Equal(replacement.Session.SessionId, registry.RequestJoin(Guid.NewGuid(), "AAAAA").SessionId);
    }

    [Fact]
    public void Actor_session_and_global_budgets_are_independent_and_bounded()
    {
        var actorRegistry = Registry(); var actor = Guid.NewGuid();
        for (var i = 0; i < 10; i++) Assert.Equal(400, Assert.Throws<DomainException>(() => actorRegistry.RequestJoin(actor, "!", $"ip-{i}")).StatusCode);
        Assert.Equal(429, Assert.Throws<DomainException>(() => actorRegistry.RequestJoin(actor, "!", "new-ip")).StatusCode);

        var registry = Registry(); var owner = Guid.NewGuid(); var session = registry.Create(owner);
        for (var i = 0; i < 10; i++)
        {
            var request = registry.RequestJoin(Guid.NewGuid(), session.Invitation.Code, $"ip-{i}");
            registry.Reject(owner, request.SessionId, request.RequestId);
        }
        Assert.Equal(429, Assert.Throws<DomainException>(() => registry.RequestJoin(Guid.NewGuid(), session.Invitation.Code, "new-ip")).StatusCode);

        var global = Registry();
        for (var i = 0; i < 1000; i++)
        {
            var error = Assert.Throws<DomainException>(() => global.RequestJoin(Guid.NewGuid(), "!", $"ip-{i}"));
            Assert.Equal(i < 100 ? 400 : 429, error.StatusCode);
        }
        Assert.InRange(global.TrackedRateKeys, 1, 201);
        clock.Advance(TimeSpan.FromMinutes(1)); global.SweepExpired();
        Assert.Equal(0, global.TrackedRateKeys);
    }

    [Fact]
    public void Refresh_invalidates_pending_approval_from_retired_invitation()
    {
        var registry = Registry(); var owner = Guid.NewGuid(); var created = registry.Create(owner);
        var request = registry.RequestJoin(Guid.NewGuid(), created.Invitation.Code);
        registry.RefreshInvitation(owner, created.Session.SessionId);
        Assert.Equal(404, Assert.Throws<DomainException>(() => registry.Approve(owner, request.SessionId, request.RequestId)).StatusCode);
    }

    [Fact]
    public void FindActive_returns_active_paired_session_for_both_owner_and_guest()
    {
        var registry = Registry();
        var owner = Guid.NewGuid();
        var guest = Guid.NewGuid();

        // 1. Unpaired returns null
        Assert.Null(registry.FindActive(owner));
        var created = registry.Create(owner);
        Assert.Null(registry.FindActive(owner));

        // 2. Once paired, returns session for both owner and guest
        var request = registry.RequestJoin(guest, created.Invitation.Code);
        var paired = registry.Approve(owner, created.Session.SessionId, request.RequestId);
        var foundForOwner = registry.FindActive(owner);
        var foundForGuest = registry.FindActive(guest);

        Assert.NotNull(foundForOwner);
        Assert.NotNull(foundForGuest);
        Assert.Equal(paired.SessionId, foundForOwner.SessionId);
        Assert.Equal(paired.SessionId, foundForGuest.SessionId);

        // 3. Other random actors return null
        Assert.Null(registry.FindActive(Guid.NewGuid()));

        // 4. Closed session returns null
        registry.Close(owner, paired.SessionId);
        Assert.Null(registry.FindActive(owner));
        Assert.Null(registry.FindActive(guest));
    }

    [Fact]
    public void Paired_session_survives_unpaired_idle_ttl_and_expires_at_paired_idle_ttl()
    {
        var options = new SessionOptions();
        var registry = new SessionRegistry(clock, new PairingCodeGenerator(), options);
        var owner = Guid.NewGuid();
        var guest = Guid.NewGuid();
        var unpaired = registry.Create(owner);
        var pairedCreated = registry.Create(owner);
        var request = registry.RequestJoin(guest, pairedCreated.Invitation.Code);
        registry.Approve(owner, pairedCreated.Session.SessionId, request.RequestId);

        clock.Advance(options.IdleTtl);
        registry.SweepExpired();

        Assert.Throws<DomainException>(() => registry.RequireMember(owner, unpaired.Session.SessionId));
        Assert.Equal(SessionState.Paired, registry.RequirePaired(owner, pairedCreated.Session.SessionId).State);

        clock.Advance(options.PairedIdleTtl - options.IdleTtl);
        registry.SweepExpired();

        Assert.Throws<DomainException>(() => registry.RequirePaired(owner, pairedCreated.Session.SessionId));
    }
}
