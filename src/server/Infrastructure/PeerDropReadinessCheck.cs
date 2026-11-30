using Microsoft.Extensions.Diagnostics.HealthChecks;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;

namespace PeerDrop.Server.Infrastructure;

public sealed class PeerDropReadinessCheck(
    ActorRegistry actors,
    SessionRegistry sessions,
    SignalRConnections connections,
    SessionCleanupService cleanupService) : IHealthCheck
{
    public Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        if (actors is null || sessions is null || connections is null || !cleanupService.IsHealthy)
        {
            return Task.FromResult(HealthCheckResult.Unhealthy("PeerDrop core services are not ready."));
        }

        return Task.FromResult(HealthCheckResult.Healthy());
    }
}
