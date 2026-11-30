using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;

namespace PeerDrop.Server.Infrastructure;

public sealed class LimitsOptions
{
    public const string SectionName = "PeerDrop:Limits";

    [Range(1, 1_000_000)]
    public int MaxActors { get; set; } = 100;

    public TimeSpan ActorTtl { get; set; } = TimeSpan.FromHours(24);

    [Range(1, 1_000_000)]
    public int MaxBindings { get; set; } = 100;

    [Range(1, 1_000_000)]
    public int MaxNegotiations { get; set; } = 100;

    [Range(1, 1_000)]
    public int MaxPendingPerSession { get; set; } = 3;

    [Range(1, 10_000_000)]
    public int MaxRateKeys { get; set; } = 1400;

    public TimeSpan RateWindow { get; set; } = TimeSpan.FromMinutes(1);

    [Range(1, 100_000)]
    public int SessionCreatePerActorPerMinute { get; set; } = 10;

    [Range(1, 1_000_000)]
    public int JoinGlobalPerMinute { get; set; } = 100;

    [Range(1, 100_000)]
    public int JoinPerIpPerMinute { get; set; } = 5;

    [Range(1, 100_000)]
    public int JoinPerActorPerMinute { get; set; } = 10;

    [Range(1, 100_000)]
    public int JoinPerSessionPerMinute { get; set; } = 10;

    public TimeSpan SweepInterval { get; set; } = TimeSpan.FromSeconds(20);

    [Range(1024, 10 * 1024 * 1024)]
    public int MaxHubMessageBytes { get; set; } = 96 * 1024;

    [Range(1, 512)]
    public int MaxLabelLength { get; set; } = 64;
}

public sealed class LimitsOptionsValidator : IValidateOptions<LimitsOptions>
{
    public ValidateOptionsResult Validate(string? name, LimitsOptions options)
    {
        List<string>? failures = null;

        if (options.ActorTtl <= TimeSpan.Zero)
            (failures ??= []).Add($"{nameof(LimitsOptions.ActorTtl)} must be positive.");

        if (options.RateWindow <= TimeSpan.Zero)
            (failures ??= []).Add($"{nameof(LimitsOptions.RateWindow)} must be positive.");

        if (options.SweepInterval <= TimeSpan.Zero)
            (failures ??= []).Add($"{nameof(LimitsOptions.SweepInterval)} must be positive.");

        return failures is null
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail(failures);
    }
}
