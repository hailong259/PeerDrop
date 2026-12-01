using System.Net;
using System.Net.Http.Json;
using PeerDrop.Server.Features.Sessions;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Integration")]
public sealed class PairingEndpointTests
{
    [Theory]
    [InlineData("http://localhost:8080")]
    [InlineData("https://localhost:8443")]
    public async Task Invitation_url_tracks_configured_origin_and_new_code(string origin)
    {
        await using var app = new ServerFixture();
        var token = TestContext.Current.CancellationToken;
        app.ConfigurationOverrides["PeerDrop:PublicOrigin"] = origin;
        var owner = await app.CreateActorAsync();
        using var create = await owner.Client.PostAsJsonAsync("/api/sessions", new { }, token);
        create.EnsureSuccessStatusCode();
        var reply = await create.Content.ReadFromJsonAsync<InvitationEnvelope>(token);
        Assert.NotNull(reply);
        Assert.Equal(origin + "/?code=" + reply.Invitation.Code, reply.Invitation.Url);
        using var refresh = await owner.Client.PostAsJsonAsync($"/api/sessions/{reply.Session.SessionId}/invitation", new { }, token);
        refresh.EnsureSuccessStatusCode();
        var next = await refresh.Content.ReadFromJsonAsync<InvitationBody>(token);
        Assert.NotNull(next);
        Assert.NotEqual(reply.Invitation.Code, next.Code);
        Assert.Equal(origin + "/?code=" + next.Code, next.Url);
    }

    private sealed record InvitationBody(string Code, string? Url);
    private sealed record InvitationEnvelope(SessionView Session, InvitationBody Invitation);

    private static CancellationToken Token => TestContext.Current.CancellationToken;
    [Fact]
    public async Task Concurrent_HTTP_approvals_accept_only_one_guest()
    {
        await using var app = new ServerFixture();
        var owner = await app.CreateActorAsync(); var first = await app.CreateActorAsync(); var second = await app.CreateActorAsync();
        var create = await owner.Client.PostAsJsonAsync("/api/sessions", new { }, Token);
        Assert.Equal(HttpStatusCode.OK, create.StatusCode);
        var session = (await create.Content.ReadFromJsonAsync<CreateSessionReply>(Token))!;
        var requests = await Task.WhenAll(new[] { first, second }.Select(async actor =>
        {
            var response = await actor.Client.PostAsJsonAsync("/api/join-requests", new { code = session.Invitation.Code }, Token);
            response.EnsureSuccessStatusCode(); return (await response.Content.ReadFromJsonAsync<JoinRequestView>(Token))!;
        }));
        Assert.Equal(HttpStatusCode.Forbidden, (await first.Client.PostAsJsonAsync($"/api/sessions/{session.Session.SessionId}/requests/{requests[0].RequestId}/approve", new { }, Token)).StatusCode);
        var approvals = await Task.WhenAll(requests.Select(request => owner.Client.PostAsJsonAsync($"/api/sessions/{request.SessionId}/requests/{request.RequestId}/approve", new { }, Token)));
        Assert.Single(approvals, reply => reply.StatusCode == HttpStatusCode.OK);
        Assert.Single(approvals, reply => reply.StatusCode == HttpStatusCode.Conflict);
        var third = await app.CreateActorAsync();
        Assert.Equal(HttpStatusCode.BadRequest, (await third.Client.PostAsJsonAsync("/api/join-requests", new { code = session.Invitation.Code }, Token)).StatusCode);
    }

    [Fact]
    public async Task Missing_auth_or_csrf_cannot_create_session()
    {
        await using var app = new ServerFixture(); using var anonymous = app.NewClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsJsonAsync("/api/sessions", new { }, Token)).StatusCode);
        var actor = await app.CreateActorAsync(); actor.Client.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.Forbidden, (await actor.Client.PostAsJsonAsync("/api/sessions", new { }, Token)).StatusCode);
    }

    [Fact]
    public async Task Invalid_codes_consume_IP_budget()
    {
        await using var app = new ServerFixture(); var actor = await app.CreateActorAsync();
        for (var i = 0; i < 5; i++) Assert.Equal(HttpStatusCode.BadRequest, (await actor.Client.PostAsJsonAsync("/api/join-requests", new { code = "!" }, Token)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await actor.Client.PostAsJsonAsync("/api/join-requests", new { code = "00000" }, Token)).StatusCode);
        app.Clock.Advance(TimeSpan.FromMinutes(1));
        Assert.Equal(HttpStatusCode.BadRequest, (await actor.Client.PostAsJsonAsync("/api/join-requests", new { code = "!" }, Token)).StatusCode);
    }

    [Fact]
    public async Task Device_label_is_bounded_and_carried_as_untrusted_text()
    {
        await using var app=new ServerFixture();var owner=await app.CreateActorAsync();var guest=await app.CreateActorAsync();
        var create=await owner.Client.PostAsJsonAsync("/api/sessions",new {},Token);
        var session=(await create.Content.ReadFromJsonAsync<CreateSessionReply>(Token))!;
        var oversized=await guest.Client.PostAsJsonAsync("/api/join-requests",new {code=session.Invitation.Code,label=new string('a',65)},Token);
        Assert.Equal(HttpStatusCode.BadRequest,oversized.StatusCode);
        const string label="<img src=x onerror=alert(1)>";
        var reply=await guest.Client.PostAsJsonAsync("/api/join-requests",new {code=session.Invitation.Code,label},Token);
        reply.EnsureSuccessStatusCode();Assert.Equal(label,(await reply.Content.ReadFromJsonAsync<JoinRequestView>(Token))!.Label);
    }

    private sealed record CurrentSessionEnvelope(SessionView Session);

    [Fact]
    public async Task Current_session_returns_404_when_unpaired_and_200_with_session_when_paired()
    {
        await using var app = new ServerFixture();
        var owner = await app.CreateActorAsync();
        var guest = await app.CreateActorAsync();

        // 1. Before pairing: both return 404
        var ownerUnpaired = await owner.Client.GetAsync("/api/sessions/current", Token);
        Assert.Equal(HttpStatusCode.NotFound, ownerUnpaired.StatusCode);
        var guestUnpaired = await guest.Client.GetAsync("/api/sessions/current", Token);
        Assert.Equal(HttpStatusCode.NotFound, guestUnpaired.StatusCode);

        // 2. Create session & request join (still inviting, not paired)
        var create = await owner.Client.PostAsJsonAsync("/api/sessions", new { }, Token);
        create.EnsureSuccessStatusCode();
        var session = (await create.Content.ReadFromJsonAsync<CreateSessionReply>(Token))!;
        Assert.Equal(HttpStatusCode.NotFound, (await owner.Client.GetAsync("/api/sessions/current", Token)).StatusCode);

        var join = await guest.Client.PostAsJsonAsync("/api/join-requests", new { code = session.Invitation.Code }, Token);
        join.EnsureSuccessStatusCode();
        var request = (await join.Content.ReadFromJsonAsync<JoinRequestView>(Token))!;

        // 3. Approve -> State is "paired"
        var approve = await owner.Client.PostAsJsonAsync($"/api/sessions/{session.Session.SessionId}/requests/{request.RequestId}/approve", new { }, Token);
        approve.EnsureSuccessStatusCode();

        // 4. Now both owner and guest get 200 with the active session
        var ownerCurrent = await owner.Client.GetAsync("/api/sessions/current", Token);
        Assert.Equal(HttpStatusCode.OK, ownerCurrent.StatusCode);
        var ownerEnvelope = await ownerCurrent.Content.ReadFromJsonAsync<CurrentSessionEnvelope>(Token);
        Assert.NotNull(ownerEnvelope);
        Assert.Equal(session.Session.SessionId, ownerEnvelope.Session.SessionId);
        Assert.Equal(SessionState.Paired, ownerEnvelope.Session.State);

        var guestCurrent = await guest.Client.GetAsync("/api/sessions/current", Token);
        Assert.Equal(HttpStatusCode.OK, guestCurrent.StatusCode);
        var guestEnvelope = await guestCurrent.Content.ReadFromJsonAsync<CurrentSessionEnvelope>(Token);
        Assert.NotNull(guestEnvelope);
        Assert.Equal(session.Session.SessionId, guestEnvelope.Session.SessionId);

        // 5. Close session -> both return 404 again
        var close = await owner.Client.PostAsJsonAsync($"/api/sessions/{session.Session.SessionId}/close", new { }, Token);
        close.EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await owner.Client.GetAsync("/api/sessions/current", Token)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await guest.Client.GetAsync("/api/sessions/current", Token)).StatusCode);
    }
}
