namespace PeerDrop.Server.Tests;
public sealed class ManualTimeProvider(DateTimeOffset? initial = null) : TimeProvider
{
    private DateTimeOffset now = initial ?? new DateTimeOffset(2026, 11, 16, 0, 0, 0, TimeSpan.Zero);
    public override DateTimeOffset GetUtcNow() => now;
    public void Advance(TimeSpan amount) => now += amount;
}
