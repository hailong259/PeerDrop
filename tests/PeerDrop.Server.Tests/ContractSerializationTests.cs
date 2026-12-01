using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class ContractSerializationTests
{
    [Fact]
    public void SessionState_and_SdpType_serialize_as_expected_lowercase_wire_strings()
    {
        var session = new SessionView(Guid.Empty, Guid.Empty, null, SessionState.Inviting);
        var paired = session with { State = SessionState.Paired };
        var offer = new SdpEnvelope(Guid.Empty, Guid.Empty, SdpType.Offer, "v=0");
        var answer = offer with { Type = SdpType.Answer };

        Assert.Contains("\"state\":\"inviting\"", JsonSerializer.Serialize(session, JsonSerializerOptions.Web));
        Assert.Contains("\"state\":\"paired\"", JsonSerializer.Serialize(paired, JsonSerializerOptions.Web));
        Assert.Contains("\"type\":\"offer\"", JsonSerializer.Serialize(offer, JsonSerializerOptions.Web));
        Assert.Contains("\"type\":\"answer\"", JsonSerializer.Serialize(answer, JsonSerializerOptions.Web));

        var parsedSession = JsonSerializer.Deserialize<SessionView>(
            JsonSerializer.Serialize(paired, JsonSerializerOptions.Web),
            JsonSerializerOptions.Web);
        var parsedOffer = JsonSerializer.Deserialize<SdpEnvelope>(
            JsonSerializer.Serialize(offer, JsonSerializerOptions.Web),
            JsonSerializerOptions.Web);

        Assert.Equal(SessionState.Paired, parsedSession?.State);
        Assert.Equal(SdpType.Offer, parsedOffer?.Type);
    }

    [Fact]
    public async Task Signaling_components_resolve_from_DI_and_use_per_type_logger_categories()
    {
        await using var app = new ServerFixture
        {
            ConfigurationOverrides =
            {
                ["Logging:LogLevel:PeerDrop.Server.Features.Signaling.PermitIssuer"] = "Debug"
            }
        };
        Assert.NotNull(app.Services.GetRequiredService<ConnectionTracker>());
        Assert.NotNull(app.Services.GetRequiredService<NegotiationCoordinator>());
        Assert.NotNull(app.Services.GetRequiredService<PermitIssuer>());
        Assert.NotNull(app.Services.GetRequiredService<SignalRConnections>());

        var pair = await Pending(app);
        await Approve(pair.Owner, pair.Request);
        await using var owner = await SignalRTestClient.ConnectAsync(app, pair.Owner);
        await using var guest = await SignalRTestClient.ConnectAsync(app, pair.Guest);

        await owner.Connection.InvokeAsync<BatchOfferPermit>("AuthorizeBatchOffer", pair.Request.SessionId, Guid.NewGuid(), TestContext.Current.CancellationToken);

        var permitLogs = app.Logs.Entries.Where(e => e.Category == typeof(PermitIssuer).FullName).ToArray();
        Assert.Contains(permitLogs, e => e.Level == LogLevel.Debug && e.Message.Contains("AuthorizeBatchOfferAsync"));
    }

    private static async Task<(TestActor Owner, JoinRequestView Request, TestActor Guest)> Pending(ServerFixture app)
    {
        var owner = await app.CreateActorAsync();
        var guest = await app.CreateActorAsync();
        var created = await owner.Client.PostAsJsonAsync("/api/sessions", new { }, TestContext.Current.CancellationToken);
        created.EnsureSuccessStatusCode();
        var session = (await created.Content.ReadFromJsonAsync<CreateSessionReply>(TestContext.Current.CancellationToken))!;
        var join = await guest.Client.PostAsJsonAsync("/api/join-requests", new { code = session.Invitation.Code }, TestContext.Current.CancellationToken);
        join.EnsureSuccessStatusCode();
        var req = (await join.Content.ReadFromJsonAsync<JoinRequestView>(TestContext.Current.CancellationToken))!;
        return (owner, req, guest);
    }

    private static async Task Approve(TestActor owner, JoinRequestView request)
    {
        var res = await owner.Client.PostAsJsonAsync($"/api/sessions/{request.SessionId}/requests/{request.RequestId}/approve", new { }, TestContext.Current.CancellationToken);
        res.EnsureSuccessStatusCode();
    }
}
