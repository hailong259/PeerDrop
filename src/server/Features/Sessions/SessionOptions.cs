using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;

namespace PeerDrop.Server.Features.Sessions;

public sealed class SessionOptions
{
    public const string SectionName = "PeerDrop:Sessions";

    [Range(1, 1_000_000)]
    public int MaxSessions { get; set; } = 100;

    public TimeSpan InvitationTtl { get; set; } = TimeSpan.FromMinutes(10);
    public TimeSpan PendingTtl { get; set; } = TimeSpan.FromSeconds(60);
    public TimeSpan IdleTtl { get; set; } = TimeSpan.FromMinutes(10);
    public TimeSpan PairedIdleTtl { get; set; } = TimeSpan.FromHours(2);
}

public sealed class SessionOptionsValidator : IValidateOptions<SessionOptions>
{
    public ValidateOptionsResult Validate(string? name, SessionOptions options)
    {
        List<string>? failures = null;

        if (options.InvitationTtl <= TimeSpan.Zero)
            (failures ??= []).Add($"{nameof(SessionOptions.InvitationTtl)} must be positive.");

        if (options.PendingTtl <= TimeSpan.Zero)
            (failures ??= []).Add($"{nameof(SessionOptions.PendingTtl)} must be positive.");

        if (options.IdleTtl <= TimeSpan.Zero)
            (failures ??= []).Add($"{nameof(SessionOptions.IdleTtl)} must be positive.");

        if (options.PairedIdleTtl <= TimeSpan.Zero)
            (failures ??= []).Add($"{nameof(SessionOptions.PairedIdleTtl)} must be positive.");

        return failures is null
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail(failures);
    }
}
