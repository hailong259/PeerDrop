using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;

namespace PeerDrop.Server.Features.Signaling;

public sealed class SignalingOptions
{
    public const string SectionName = "PeerDrop:Signaling";

    [Range(1024, 10 * 1024 * 1024)]
    public int MaxSdpBytes { get; set; } = 64 * 1024;

    [Range(256, 1024 * 1024)]
    public int MaxCandidateBytes { get; set; } = 4 * 1024;

    [Range(1, 10_000)]
    public int MaxCandidates { get; set; } = 256;

    [Range(1, 100_000)]
    public int MaxCallsPerMinute { get; set; } = 400;

    public TimeSpan SendTimeout { get; set; } = TimeSpan.FromSeconds(5);
    public TimeSpan PermitTtl { get; set; } = TimeSpan.FromMinutes(2);
}

public sealed class SignalingOptionsValidator : IValidateOptions<SignalingOptions>
{
    public ValidateOptionsResult Validate(string? name, SignalingOptions options)
    {
        List<string>? failures = null;

        if (options.SendTimeout <= TimeSpan.Zero)
            (failures ??= []).Add($"{nameof(SignalingOptions.SendTimeout)} must be positive.");

        if (options.PermitTtl <= TimeSpan.Zero)
            (failures ??= []).Add($"{nameof(SignalingOptions.PermitTtl)} must be positive.");

        return failures is null
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail(failures);
    }
}
