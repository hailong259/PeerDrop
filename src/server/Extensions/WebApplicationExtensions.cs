using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Microsoft.AspNetCore.StaticFiles;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Features.Turn;
using PeerDrop.Server.Infrastructure;
using PeerDrop.Server.Security;

namespace PeerDrop.Server.Extensions;

public static class WebApplicationExtensions
{
    public static string[] ValidateAndReadStunUrls(this IConfiguration configuration)
    {
        var stunUrls = (configuration.GetSection("PeerDrop:StunUrls").Get<string[]>() ?? [])
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        if (stunUrls.Any(url =>
            (!url.StartsWith("stun:", StringComparison.OrdinalIgnoreCase) && !url.StartsWith("stuns:", StringComparison.OrdinalIgnoreCase))
            || url.IndexOf(':') == url.Length - 1
            || url.Any(char.IsWhiteSpace)
            || url.Contains('@')))
        {
            throw new InvalidOperationException("STUN_ONLY: only STUN URLs without credentials are permitted");
        }

        return stunUrls;
    }

    public static WebApplication UsePeerDropPipeline(this WebApplication app)
    {
        if (app.Configuration["PeerDrop:TestClockFile"] is not null && !app.Environment.IsEnvironment("Testing"))
            throw new InvalidOperationException("TEST_CLOCK_REQUIRES_TESTING");

        _ = app.Services.GetRequiredService<PublicOrigin>();

        app.UseMiddleware<ApiErrors>();
        app.UseForwardedHeaders();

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

        return app;
    }

    public static WebApplication MapPeerDropEndpoints(this WebApplication app, string[] stunUrls)
    {
        var instanceId = Guid.TryParse(app.Configuration["PeerDrop:InstanceId"], out var configuredInstance)
            ? configuredInstance
            : Guid.NewGuid();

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
        app.MapGet("/api/connection-config", () => new
        {
            iceServers = stunUrls.Select(url => new { urls = new[] { url } }).ToArray(),
            iceTransportPolicy = "all"
        }).RequireAuthorization();
        app.MapSessions();
        app.MapTurnCredentials();
        app.MapHub<PeerHub>("/hubs/peer", options =>
        {
            options.ApplicationMaxBufferSize = 96 * 1024;
            options.TransportMaxBufferSize = 96 * 1024;
        });

        return app;
    }
}
