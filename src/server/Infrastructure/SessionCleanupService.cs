using Microsoft.Extensions.Options;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;

namespace PeerDrop.Server.Infrastructure;

public sealed partial class SessionCleanupService(
    SessionRegistry sessions,
    SignalRConnections connections,
    TimeProvider clock,
    ILogger<SessionCleanupService> logger,
    IOptions<LimitsOptions>? limitsOptions = null) : BackgroundService
{
    private readonly LimitsOptions _limits = limitsOptions?.Value ?? new LimitsOptions();

    [LoggerMessage(Level = LogLevel.Warning, Message = "Control notification timed out during cleanup")]
    private static partial void LogCleanupTimeout(ILogger logger);

    [LoggerMessage(Level = LogLevel.Error, Message = "Cleanup sweep tick failed")]
    private static partial void LogCleanupFailed(ILogger logger, Exception error);

    private bool _faulted;

    public bool IsHealthy => !Volatile.Read(ref _faulted);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(_limits.SweepInterval, clock);
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                try
                {
                    sessions.SweepExpired();
                    try
                    {
                        await connections.SweepAsync();
                    }
                    catch (TimeoutException)
                    {
                        LogCleanupTimeout(logger);
                    }
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception error)
                {
                    LogCleanupFailed(logger, error);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
        catch
        {
            Volatile.Write(ref _faulted, true);
            throw;
        }
    }
}
