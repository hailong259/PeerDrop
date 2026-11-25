namespace PeerDrop.Server.Features.Sessions;
public sealed class SessionOptions
{
    public int MaxSessions { get; init; } = 100;
    public TimeSpan InvitationTtl { get; init; } = TimeSpan.FromMinutes(10);
    public TimeSpan PendingTtl { get; init; } = TimeSpan.FromSeconds(60);
    public TimeSpan IdleTtl { get; init; } = TimeSpan.FromMinutes(10);
    public TimeSpan PairedIdleTtl { get; init; } = TimeSpan.FromHours(2);
}
