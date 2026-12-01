using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text;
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
    private static CancellationToken Token => TestContext.Current.CancellationToken;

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

    [Fact]
    public async Task Raw_http_and_signalr_wire_frames_use_lowercase_states_and_reject_integer_sdp_types()
    {
        await using var app = new ServerFixture();
        var owner = await app.CreateActorAsync();
        var guest = await app.CreateActorAsync();

        using var ownerWs = await ConnectRawSignalRAsync(app, owner);
        await using var guestClient = await SignalRTestClient.ConnectAsync(app, guest);

        // 1. Raw HTTP POST /api/sessions emits lowercase "inviting"
        var createRes = await owner.Client.PostAsJsonAsync("/api/sessions", new { }, Token);
        createRes.EnsureSuccessStatusCode();
        var rawCreateJson = await createRes.Content.ReadAsStringAsync(Token);
        Assert.Contains("\"state\":\"inviting\"", rawCreateJson, StringComparison.Ordinal);

        var created = JsonSerializer.Deserialize<CreateSessionReply>(rawCreateJson, JsonSerializerOptions.Web)!;
        var sessionId = created.Session.SessionId;

        await SendSignalRFrameAsync(ownerWs, $"{{\"type\":1,\"invocationId\":\"obs-1\",\"target\":\"ObserveSession\",\"arguments\":[\"{sessionId}\"]}}");
        _ = await ReadSignalRFramesUntilAsync(ownerWs, f => f.Contains("\"invocationId\":\"obs-1\"", StringComparison.Ordinal));

        // 2. Join + approve emits a real SignalR wire frame containing lowercase "paired"
        var joinRes = await guest.Client.PostAsJsonAsync("/api/join-requests", new { code = created.Invitation.Code }, Token);
        joinRes.EnsureSuccessStatusCode();
        var joinReq = (await joinRes.Content.ReadFromJsonAsync<JoinRequestView>(Token))!;

        var approveRes = await owner.Client.PostAsJsonAsync($"/api/sessions/{sessionId}/requests/{joinReq.RequestId}/approve", new { }, Token);
        approveRes.EnsureSuccessStatusCode();

        var sessionChangedFrames = await ReadSignalRFramesUntilAsync(
            ownerWs,
            f => f.Contains("\"SessionChanged\"", StringComparison.Ordinal) && f.Contains("\"paired\"", StringComparison.Ordinal));
        Assert.Contains(sessionChangedFrames, f => f.Contains("\"state\":\"paired\"", StringComparison.Ordinal));

        // 3. BeginAttempt + send numeric SdpType 0 and 7 over raw SignalR wire: both must be rejected
        await SendSignalRFrameAsync(ownerWs, $"{{\"type\":1,\"invocationId\":\"att-1\",\"target\":\"BeginAttempt\",\"arguments\":[\"{sessionId}\"]}}");
        var attemptFrames = await ReadSignalRFramesUntilAsync(ownerWs, f => f.Contains("\"invocationId\":\"att-1\"", StringComparison.Ordinal));
        var attemptCompletion = attemptFrames.Last(f => f.Contains("\"invocationId\":\"att-1\"", StringComparison.Ordinal));
        using var attemptDoc = JsonDocument.Parse(attemptCompletion);
        var attemptId = attemptDoc.RootElement.GetProperty("result").GetProperty("attemptId").GetGuid();

        await SendSignalRFrameAsync(
            ownerWs,
            $"{{\"type\":1,\"invocationId\":\"sdp-zero\",\"target\":\"RelaySdp\",\"arguments\":[{{\"sessionId\":\"{sessionId}\",\"attemptId\":\"{attemptId}\",\"type\":0,\"sdp\":\"v=0\"}}]}}");
        var sdpZeroFrames = await ReadSignalRFramesUntilAsync(ownerWs, f => f.Contains("\"invocationId\":\"sdp-zero\"", StringComparison.Ordinal));
        Assert.Contains("\"error\":", sdpZeroFrames.Last(f => f.Contains("\"invocationId\":\"sdp-zero\"", StringComparison.Ordinal)), StringComparison.Ordinal);

        await SendSignalRFrameAsync(
            ownerWs,
            $"{{\"type\":1,\"invocationId\":\"sdp-seven\",\"target\":\"RelaySdp\",\"arguments\":[{{\"sessionId\":\"{sessionId}\",\"attemptId\":\"{attemptId}\",\"type\":7,\"sdp\":\"v=0\"}}]}}");
        var sdpSevenFrames = await ReadSignalRFramesUntilAsync(ownerWs, f => f.Contains("\"invocationId\":\"sdp-seven\"", StringComparison.Ordinal));
        Assert.Contains("\"error\":", sdpSevenFrames.Last(f => f.Contains("\"invocationId\":\"sdp-seven\"", StringComparison.Ordinal)), StringComparison.Ordinal);

        Assert.Empty(guestClient.ReceivedSdp);
    }

    private static async Task<WebSocket> ConnectRawSignalRAsync(ServerFixture app, TestActor actor)
    {
        var negotiate = await actor.Client.PostAsync("/hubs/peer/negotiate?negotiateVersion=1", new StringContent(""), Token);
        negotiate.EnsureSuccessStatusCode();
        var negDoc = await negotiate.Content.ReadFromJsonAsync<JsonElement>(Token);
        var token = negDoc.GetProperty("connectionToken").GetString()!;

        var wsClient = app.Server.CreateWebSocketClient();
        wsClient.ConfigureRequest = req =>
        {
            req.Headers.Origin = app.ConfiguredOrigin;
            req.Headers.Cookie = actor.CookieHeader;
            req.Headers["X-CSRF-TOKEN"] = actor.CsrfToken;
        };

        var wsUri = new UriBuilder(app.ConfiguredOrigin)
        {
            Scheme = new Uri(app.ConfiguredOrigin).Scheme == "https" ? "wss" : "ws",
            Path = "/hubs/peer",
            Query = $"id={Uri.EscapeDataString(token)}"
        }.Uri;

        var ws = await wsClient.ConnectAsync(wsUri, Token);
        await SendSignalRFrameAsync(ws, "{\"protocol\":\"json\",\"version\":1}");
        _ = await ReadSignalRFramesUntilAsync(ws, _ => true);
        return ws;
    }

    private static Task SendSignalRFrameAsync(WebSocket ws, string json)
    {
        var bytes = Encoding.UTF8.GetBytes(json + "\u001e");
        return ws.SendAsync(bytes, WebSocketMessageType.Text, endOfMessage: true, Token);
    }

    private static async Task<List<string>> ReadSignalRFramesUntilAsync(WebSocket ws, Func<string, bool> predicate)
    {
        var frames = new List<string>();
        var buffer = new byte[8192];
        var pending = new StringBuilder();
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(5);

        while (DateTime.UtcNow < deadline)
        {
            var result = await ws.ReceiveAsync(buffer, Token);
            if (result.MessageType == WebSocketMessageType.Close) break;
            pending.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));

            var text = pending.ToString();
            var parts = text.Split('\u001e');
            pending.Clear();
            pending.Append(parts[^1]);

            for (var i = 0; i < parts.Length - 1; i++)
            {
                if (parts[i].Length == 0) continue;
                frames.Add(parts[i]);
                if (predicate(parts[i])) return frames;
            }
        }

        Assert.Fail($"Expected SignalR frame not received. Received: {string.Join(" | ", frames)}");
        return frames;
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
