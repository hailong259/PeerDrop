namespace PeerDrop.Server.Features.Signaling;
public sealed class SignalingOptions
{
    public int MaxSdpBytes { get; init; } = 64 * 1024;
    public int MaxCandidateBytes { get; init; } = 4 * 1024;
    public int MaxCandidates { get; init; } = 256;
    public int MaxCallsPerMinute { get; init; } = 400;
    public TimeSpan SendTimeout { get; init; } = TimeSpan.FromSeconds(5);
    public TimeSpan PermitTtl { get; init; } = TimeSpan.FromMinutes(2);
}
