using System.Globalization;
namespace PeerDrop.Server.Infrastructure;
// Internal browser-test host seam. Enabled only by process configuration in
// Testing; there is no network endpoint and the host's wall clock never moves.
internal sealed class FileOffsetTimeProvider : TimeProvider
{
    private readonly string path;
    private readonly TimeProvider source;
    public FileOffsetTimeProvider(string path, TimeProvider? source = null)
    {
        this.path = Path.GetFullPath(path); this.source = source ?? TimeProvider.System; _ = OffsetSeconds();
    }
    private long OffsetSeconds()
    {
        if (new FileInfo(path).Length is < 1 or > 32
            || !long.TryParse(File.ReadAllText(path), NumberStyles.None, CultureInfo.InvariantCulture, out var offset)
            || offset is < 0 or > 604800) throw new InvalidOperationException("TEST_CLOCK_INVALID");
        return offset;
    }
    public override DateTimeOffset GetUtcNow() => source.GetUtcNow().AddSeconds(OffsetSeconds());
    public override long GetTimestamp() => source.GetTimestamp();
    public override long TimestampFrequency => source.TimestampFrequency;
    public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period) => source.CreateTimer(callback, state, dueTime, period);
}
