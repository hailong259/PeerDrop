using System.Net;
using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Features.Turn;
using PeerDrop.Server.Infrastructure;
using PeerDrop.Server.Security;

namespace PeerDrop.Server.Extensions;

public static class WebApplicationExtensions
{
    public static WebApplication UsePeerDropPipeline(this WebApplication app)
    {
        _ = app.Services.GetRequiredService<PublicOrigin>();
        var metrics = app.Services.GetRequiredService<PeerDropMetrics>();
        var sessions = app.Services.GetRequiredService<SessionRegistry>();
        var tracker = app.Services.GetRequiredService<ConnectionTracker>();
        metrics.ObserveActiveSessions(() => sessions.ActiveSessionCount);
        metrics.ObserveActiveBindings(() => tracker.ActiveBindingCount);

        app.UseForwardedHeaders();
        app.UseMiddleware<SecurityHeaders>();
        app.UseExceptionHandler();

        if (app.Environment.IsEnvironment("Testing"))
        {
            app.Use(async (context, next) =>
            {
                if (context.Request.Headers.TryGetValue("X-Test-Remote-IP", out var ipHeader)
                    && IPAddress.TryParse(ipHeader.ToString(), out var testIp))
                {
                    context.Connection.RemoteIpAddress = testIp;
                }

                await next();
            });
        }

        if (Directory.Exists(app.Environment.WebRootPath))
        {
            var contentTypes = new FileExtensionContentTypeProvider();
            contentTypes.Mappings[".webmanifest"] = "application/manifest+json";
            app.UseDefaultFiles();
            app.UseStaticFiles(new StaticFileOptions { ContentTypeProvider = contentTypes });
        }

        app.UseWebSockets();
        app.UseAuthentication();
        app.UseMiddleware<OriginAndCsrf>();
        app.UseAuthorization();
        app.UseRateLimiter();

        return app;
    }

    public static WebApplication MapPeerDropEndpoints(this WebApplication app)
    {
        var peerDrop = app.Services.GetRequiredService<IOptions<PeerDropOptions>>().Value;
        var turn = app.Services.GetRequiredService<IOptions<TurnOptions>>().Value;
        var limits = app.Services.GetRequiredService<IOptions<LimitsOptions>>().Value;
        var stunUrls = peerDrop.StunUrls.Distinct(StringComparer.Ordinal).ToList();
        if (stunUrls.Count == 0
            && !string.IsNullOrEmpty(turn.Secret)
            && TurnOptionsValidator.IsReachableServer(turn.Server)
            && (turn.EnableUdp || turn.EnableTcp))
        {
            stunUrls.Add($"stun:{turn.Server.Trim()}:{turn.Port}");
        }
        var instanceId = peerDrop.InstanceId ?? Guid.NewGuid();

        app.MapHealthChecks("/health/live", new HealthCheckOptions { Predicate = _ => false });
        app.MapHealthChecks("/health/ready", new HealthCheckOptions
        {
            Predicate = check => check.Tags.Contains("ready"),
            ResponseWriter = (context, _) =>
            {
                context.Response.ContentType = "application/json; charset=utf-8";
                return context.Response.WriteAsJsonAsync(new { service = "PeerDrop", instanceId }, context.RequestAborted);
            }
        });
        if (app.Environment.IsDevelopment() || app.Environment.IsEnvironment("Testing"))
        {
            app.MapGet("/health/diag", (SignalRConnections connections) => connections.GetDiagnostics());
        }
        app.MapActors();
        var turnAvailable = !string.IsNullOrEmpty(turn.Secret)
            && !string.IsNullOrWhiteSpace(turn.Server)
            && (turn.EnableUdp || turn.EnableTcp || (turn.EnableTls && turn.TlsPort is not null));
        app.MapGet("/api/connection-config", () => new
        {
            iceServers = stunUrls.Select(url => new { urls = new[] { url } }).ToArray(),
            iceTransportPolicy = "all",
            turnAvailable
        }).RequireAuthorization();
        app.MapSessions();
        app.MapTurnCredentials();
        app.MapHub<PeerHub>("/hubs/peer", options =>
        {
            options.ApplicationMaxBufferSize = limits.MaxHubMessageBytes;
            options.TransportMaxBufferSize = limits.MaxHubMessageBytes;
        });

        return app;
    }
}
