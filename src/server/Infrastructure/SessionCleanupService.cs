using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;

namespace PeerDrop.Server.Infrastructure;

public sealed class SessionCleanupService(SessionRegistry sessions, SignalRConnections connections, TimeProvider clock, ILogger<SessionCleanupService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(20), clock);
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                sessions.SweepExpired();
                try { await connections.SweepAsync(); }
                catch (TimeoutException) { logger.LogWarning("Control notification timed out during cleanup"); }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
    }
}
