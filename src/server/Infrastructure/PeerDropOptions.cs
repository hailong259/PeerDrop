using System.Net;
using Microsoft.Extensions.Options;

namespace PeerDrop.Server.Infrastructure;

public sealed class PeerDropOptions
{
    public const string SectionName = "PeerDrop";

    public string[] StunUrls { get; set; } = [];
    public string[] TrustedProxies { get; set; } = [];
    public string? PublicOrigin { get; set; }
    public string? TestClockFile { get; set; }
    public string? DataProtectionKeysDir { get; set; }
    public Guid? InstanceId { get; set; }
}

public sealed class PeerDropOptionsValidator(IHostEnvironment environment) : IValidateOptions<PeerDropOptions>
{
    public ValidateOptionsResult Validate(string? name, PeerDropOptions options)
    {
        List<string>? failures = null;

        if (options.TestClockFile is not null && !environment.IsEnvironment("Testing"))
        {
            (failures ??= []).Add("TEST_CLOCK_REQUIRES_TESTING");
        }

        if (options.StunUrls.Any(url =>
            (!url.StartsWith("stun:", StringComparison.OrdinalIgnoreCase) && !url.StartsWith("stuns:", StringComparison.OrdinalIgnoreCase))
            || url.IndexOf(':') == url.Length - 1
            || url.Any(char.IsWhiteSpace)
            || url.Contains('@')))
        {
            (failures ??= []).Add("STUN_ONLY: only STUN URLs without credentials are permitted");
        }

        foreach (var address in options.TrustedProxies)
        {
            if (!IPAddress.TryParse(address, out _) && !System.Net.IPNetwork.TryParse(address, out _))
            {
                (failures ??= []).Add("PeerDrop:TrustedProxies must contain IP addresses or CIDR ranges.");
                break;
            }
        }

        return failures is null
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail(failures);
    }
}
