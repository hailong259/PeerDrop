using System.Net.Http.Json;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Integration")]
public sealed class HubSecurityTests
{
    private sealed record BatchReply(Guid PermitId, Guid SessionId, Guid SenderId, Guid ReceiverId, Guid BatchId, DateTimeOffset ExpiresAt);

    [Fact]
    public async Task Batch_permit_requires_live_paired_peers_and_opaque_id()
    {
        await using var app = new ServerFixture();
        var pair = await Pending(app);
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner);
        var sessionId = pair.Request.SessionId;
        await Denied(() => owner.Connection.InvokeAsync<BatchReply>("AuthorizeBatchOffer", sessionId, Guid.NewGuid(), Token), "NOT_PAIRED");
        await Approve(pair.Owner, pair.Request);
        await Denied(() => owner.Connection.InvokeAsync<BatchReply>("AuthorizeBatchOffer", sessionId, Guid.NewGuid(), Token), "PEER_OFFLINE");
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        await Denied(() => owner.Connection.InvokeAsync<BatchReply>("AuthorizeBatchOffer", sessionId, Guid.Empty, Token), "BATCH_ID_INVALID");
        app.Services.GetRequiredService<SessionRegistry>().Close(pair.Owner.ActorId, sessionId);
        await Denied(() => owner.Connection.InvokeAsync<BatchReply>("AuthorizeBatchOffer", sessionId, Guid.NewGuid(), Token), "SESSION_EXPIRED");
    }

    [Fact]
    public async Task Batch_permit_reaches_only_the_approved_recipient()
    {
        await using var app = new ServerFixture();
        var pair = await Pending(app);
        await Approve(pair.Owner, pair.Request);
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner);
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        var outsiderActor = await app.CreateActorAsync();
        await using var outsider = await SignalRTestClient.ConnectAsync(app, outsiderActor);
        var recipient = new TaskCompletionSource<BatchReply>(TaskCreationOptions.RunContinuationsAsynchronously);
        var unexpected = new System.Collections.Concurrent.ConcurrentQueue<BatchReply>();
        using var expectedEvent = guest.Connection.On<BatchReply>("BatchOfferAuthorized", value => recipient.TrySetResult(value));
        using var senderEvent = owner.Connection.On<BatchReply>("BatchOfferAuthorized", unexpected.Enqueue);
        using var outsiderEvent = outsider.Connection.On<BatchReply>("BatchOfferAuthorized", unexpected.Enqueue);
        var batchId = Guid.NewGuid();
        var result = await owner.Connection.InvokeAsync<BatchReply>("AuthorizeBatchOffer", pair.Request.SessionId, batchId, Token);
        Assert.Equal(batchId, result.BatchId);
        Assert.Equal(pair.Owner.ActorId, result.SenderId);
        Assert.Equal(pair.Guest.ActorId, result.ReceiverId);
        Assert.Equal(pair.Request.SessionId, result.SessionId);
        Assert.Equal(app.Clock.GetUtcNow() + app.Services.GetRequiredService<IOptions<SignalingOptions>>().Value.PermitTtl, result.ExpiresAt);
        Assert.Equal(result, await recipient.Task.WaitAsync(TimeSpan.FromSeconds(5), Token));
        Assert.Empty(unexpected);
    }
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static async Task<(TestActor Owner, TestActor Guest, CreateSessionReply Created, JoinRequestView Request)> Pending(ServerFixture app)
    {
        var owner = await app.CreateActorAsync(); var guest = await app.CreateActorAsync();
        var reply = await owner.Client.PostAsJsonAsync("/api/sessions", new { }, Token); reply.EnsureSuccessStatusCode();
        var created = (await reply.Content.ReadFromJsonAsync<CreateSessionReply>(Token))!;
        var join = await guest.Client.PostAsJsonAsync("/api/join-requests", new { code = created.Invitation.Code }, Token); join.EnsureSuccessStatusCode();
        return (owner, guest, created, (await join.Content.ReadFromJsonAsync<JoinRequestView>(Token))!);
    }
    private static async Task Approve(TestActor owner, JoinRequestView request)
    {
        var response = await owner.Client.PostAsJsonAsync($"/api/sessions/{request.SessionId}/requests/{request.RequestId}/approve", new { }, Token);
        response.EnsureSuccessStatusCode();
    }
    private static async Task Denied(Func<Task> invoke, string code)
    {
        var error = await Assert.ThrowsAsync<HubException>(invoke);
        Assert.Contains(code, error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Pending_peer_cannot_observe_or_relay()
    {
        await using var app = new ServerFixture(); var pair = await Pending(app);
        await using var pending = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        await Denied(() => pending.Connection.InvokeAsync("ObserveSession", pair.Request.SessionId, Token), "NOT_A_MEMBER");
        await Denied(() => pending.Connection.InvokeAsync("RelaySdp", new SdpEnvelope(pair.Request.SessionId, Guid.NewGuid(), SdpType.Offer, "pending"), Token), "NOT_A_MEMBER");
        Assert.Empty(pending.ReceivedSdp);
    }

    [Fact]
    public async Task Spoofed_target_or_session_is_rejected()
    {
        await using var app = new ServerFixture(); var pair = await Pending(app); await Approve(pair.Owner, pair.Request);
        var outsiderActor = await app.CreateActorAsync(); await using var outsider = await SignalRTestClient.ConnectAsync(app, outsiderActor);
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner);
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        await Denied(() => outsider.Connection.InvokeAsync("ObserveSession", pair.Request.SessionId, Token), "NOT_A_MEMBER");
        await Denied(() => owner.Connection.InvokeAsync("ObserveSession", Guid.NewGuid(), Token), "SESSION_EXPIRED");
        await Denied(() => guest.Connection.InvokeAsync<Attempt>("BeginAttempt", pair.Request.SessionId, Token), "OWNER_REQUIRED");
        var attempt = await owner.Connection.InvokeAsync<Attempt>("BeginAttempt", pair.Request.SessionId, Token);
        await owner.Connection.InvokeAsync("RelaySdp", new SdpEnvelope(attempt.SessionId, attempt.AttemptId, SdpType.Offer, "owner-offer"), Token);
        await guest.SdpArrived.Task.WaitAsync(TimeSpan.FromSeconds(5), Token);
        Assert.Single(guest.ReceivedSdp, envelope => envelope.Sdp == "owner-offer");
        Assert.Empty(owner.ReceivedSdp); Assert.Empty(outsider.ReceivedSdp);
    }

    [Fact]
    public async Task Revoked_membership_is_checked_on_existing_connection()
    {
        await using var app = new ServerFixture(); var pair = await Pending(app); await Approve(pair.Owner, pair.Request);
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        await guest.Connection.InvokeAsync("ObserveSession", pair.Request.SessionId, Token);
        app.Services.GetRequiredService<SessionRegistry>().Close(pair.Owner.ActorId, pair.Request.SessionId);
        await Denied(() => guest.Connection.InvokeAsync("Heartbeat", pair.Request.SessionId, Token), "SESSION_EXPIRED");
    }

    [Fact]
    public async Task Old_attempt_candidates_are_rejected()
    {
        await using var app = new ServerFixture(); var pair = await Pending(app); await Approve(pair.Owner, pair.Request);
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner);
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        var old = await owner.Connection.InvokeAsync<Attempt>("BeginAttempt", pair.Request.SessionId, Token);
        var current = await owner.Connection.InvokeAsync<Attempt>("BeginAttempt", pair.Request.SessionId, Token);
        Assert.Equal(old.Generation + 1, current.Generation);
        await Denied(() => owner.Connection.InvokeAsync("RelayIce", new IceEnvelope(old.SessionId, old.AttemptId, "candidate:old", "0", 0), Token), "STALE_ATTEMPT");
        await owner.Connection.InvokeAsync("RelayIce", new IceEnvelope(current.SessionId, current.AttemptId, null, null, null), Token);
    }

    [Fact]
    public async Task Multiple_consecutive_attempts_are_permitted()
    {
        await using var app = new ServerFixture(); var pair = await Pending(app); await Approve(pair.Owner, pair.Request);
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner);
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        for (var i = 1; i <= 6; i++)
        {
            var attempt = await owner.Connection.InvokeAsync<Attempt>("BeginAttempt", pair.Request.SessionId, Token);
            Assert.Equal(i, attempt.Generation);
        }
    }

    [Fact]
    public async Task Payload_and_candidate_budgets_are_enforced()
    {
        await using var app = new ServerFixture(); var pair = await Pending(app); await Approve(pair.Owner, pair.Request);
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner);
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        var attempt = await owner.Connection.InvokeAsync<Attempt>("BeginAttempt", pair.Request.SessionId, Token);
        await Denied(() => owner.Connection.InvokeAsync("RelaySdp", new SdpEnvelope(attempt.SessionId, attempt.AttemptId, SdpType.Offer, new string('a', 65537)), Token), "SDP_TOO_LARGE");
        await Denied(() => owner.Connection.InvokeAsync("RelayIce", new IceEnvelope(attempt.SessionId, attempt.AttemptId, new string('a', 4097), "0", 0), Token), "CANDIDATE_TOO_LARGE");
        for (var i = 0; i < 256; i++) await owner.Connection.InvokeAsync("RelayIce", new IceEnvelope(attempt.SessionId, attempt.AttemptId, $"candidate:{i}", "0", 0), Token);
        await owner.Connection.InvokeAsync("RelayIce", new IceEnvelope(attempt.SessionId, attempt.AttemptId, "", null, null), Token);
        await owner.Connection.InvokeAsync("RelayIce", new IceEnvelope(attempt.SessionId, attempt.AttemptId, null, null, null), Token);
        await Denied(() => owner.Connection.InvokeAsync("RelayIce", new IceEnvelope(attempt.SessionId, attempt.AttemptId, "candidate:overflow", "0", 0), Token), "CANDIDATE_BUDGET");
    }

    [Fact]
    public async Task File_offer_permit_requires_live_paired_session()
    {
        await using var app = new ServerFixture(); var pair = await Pending(app);
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner);
        await Denied(() => owner.Connection.InvokeAsync<TransferPermit>("AuthorizeFileOffer", pair.Request.SessionId, Guid.NewGuid(), Token), "NOT_PAIRED");
        await Approve(pair.Owner, pair.Request);
        await Denied(() => owner.Connection.InvokeAsync<TransferPermit>("AuthorizeFileOffer", pair.Request.SessionId, Guid.NewGuid(), Token), "PEER_OFFLINE");
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        var transferId = Guid.NewGuid();
        var permit = await owner.Connection.InvokeAsync<TransferPermit>("AuthorizeFileOffer", pair.Request.SessionId, transferId, Token);
        Assert.Equal(pair.Owner.ActorId, permit.SenderId); Assert.Equal(pair.Guest.ActorId, permit.ReceiverId);
        Assert.Equal(transferId, permit.TransferId); Assert.Equal(app.Clock.GetUtcNow() + app.Services.GetRequiredService<IOptions<SignalingOptions>>().Value.PermitTtl, permit.ExpiresAt);
        await guest.PermitArrived.Task.WaitAsync(TimeSpan.FromSeconds(5), Token);
        Assert.Contains(guest.Permits, item => item.PermitId == permit.PermitId);
        app.Clock.Advance(TimeSpan.FromHours(2));
        await Denied(() => owner.Connection.InvokeAsync<TransferPermit>("AuthorizeFileOffer", pair.Request.SessionId, Guid.NewGuid(), Token), "SESSION_EXPIRED");
    }

    [Theory]
    [InlineData(false)][InlineData(true)]
    public async Task Expiry_and_explicit_close_have_distinct_events(bool explicitClose)
    {
        await using var app = new ServerFixture(); var pair = await Pending(app); await Approve(pair.Owner, pair.Request);
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner);
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        await owner.Connection.InvokeAsync("ObserveSession", pair.Request.SessionId, Token);
        await guest.Connection.InvokeAsync("ObserveSession", pair.Request.SessionId, Token);
        if (explicitClose)
        {
            var response = await pair.Owner.Client.PostAsJsonAsync($"/api/sessions/{pair.Request.SessionId}/close", new { }, Token);
            response.EnsureSuccessStatusCode();
            Assert.Equal(pair.Request.SessionId, await guest.UserClosed.Task.WaitAsync(TimeSpan.FromSeconds(5), Token));
            Assert.Empty(guest.ExpiredSessions);
        }
        else
        {
            app.Clock.Advance(TimeSpan.FromHours(2));
            await app.Services.GetRequiredService<SignalRConnections>().SweepAsync(Token);
            Assert.Equal(pair.Request.SessionId, await guest.Expired.Task.WaitAsync(TimeSpan.FromSeconds(5), Token));
            Assert.Empty(guest.UserClosedSessions);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Credential_rotation_revokes_old_connection_and_cookie_without_user_close(bool holdPoll)
    {
        await using var app = new ServerFixture(); var pair = await Pending(app);
        using var poll = new LongPollingGate(app.Server.CreateHandler());
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner, poll);
        if (holdPoll)
        {
            poll.HoldNextPoll();
            // Wake any existing poll without waiting for its completion: the
            // next poll may already be held before the invocation response.
            _ = owner.Connection.InvokeAsync("Heartbeat", Guid.Empty, Token)
                .ContinueWith(task => { _ = task.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
            await poll.Blocked.Task.WaitAsync(TimeSpan.FromSeconds(5), Token);
        }
        try { var response = await pair.Owner.Client.PostAsJsonAsync("/api/actor/renew", new { }, Token); response.EnsureSuccessStatusCode(); }
        finally { poll.Release(); }
        // Notification is best effort. A fresh LongPolling request authenticates
        // the old cookie again and can receive 401 before reading that message.
        await owner.Closed.Task.WaitAsync(TimeSpan.FromSeconds(5), Token);
        Assert.Equal(HubConnectionState.Disconnected, owner.Connection.State);
        Assert.All(owner.InvalidCredentials, reason => Assert.Equal("CREDENTIAL_ROTATED", reason));
        if (holdPoll) Assert.Contains(401, poll.PollStatuses);
        using var oldClient = app.NewClient(); oldClient.DefaultRequestHeaders.Add("Cookie", pair.Owner.CookieHeader);
        Assert.Equal(System.Net.HttpStatusCode.Unauthorized, (await oldClient.GetAsync("/api/actor", Token)).StatusCode);
        Assert.Equal(System.Net.HttpStatusCode.OK, (await pair.Owner.Client.GetAsync("/api/actor", Token)).StatusCode);
        await Assert.ThrowsAnyAsync<Exception>(() => owner.Connection.InvokeAsync("Heartbeat", pair.Request.SessionId, Token));
        Assert.Empty(owner.UserClosedSessions);
    }

    [Theory]
    [InlineData("reject","OWNER_REJECTED")]
    [InlineData("refresh","INVITATION_REFRESHED")]
    [InlineData("approve-other","SESSION_PAIRED")]
    [InlineData("close","OWNER_CLOSED")]
    public async Task Pending_guest_receives_only_own_request_resolution(string operation,string expectedReason)
    {
        await using var app = new ServerFixture(); var pair = await Pending(app);
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);
        string route;
        if (operation == "approve-other")
        {
            var winner = await app.CreateActorAsync();
            var join = await winner.Client.PostAsJsonAsync("/api/join-requests", new {code=pair.Created.Invitation.Code},Token);
            var request = (await join.Content.ReadFromJsonAsync<JoinRequestView>(Token))!;
            route = $"/api/sessions/{request.SessionId}/requests/{request.RequestId}/approve";
        }
        else route = operation switch
        {
            "reject" => $"/api/sessions/{pair.Request.SessionId}/requests/{pair.Request.RequestId}/reject",
            "refresh" => $"/api/sessions/{pair.Request.SessionId}/invitation",
            _ => $"/api/sessions/{pair.Request.SessionId}/close"
        };
        var response = await pair.Owner.Client.PostAsJsonAsync(route,new {},Token); response.EnsureSuccessStatusCode();
        var resolution = await guest.JoinResolved.Task.WaitAsync(TimeSpan.FromSeconds(5),Token);
        Assert.Equal(pair.Request.RequestId,resolution.RequestId);Assert.Equal(expectedReason,resolution.Reason);
        Assert.Empty(guest.ReceivedSdp);Assert.Empty(guest.UserClosedSessions);
    }
}
