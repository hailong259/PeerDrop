using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Security;

namespace PeerDrop.Server.Features.Turn;

public sealed class TurnOptions
{
    public const string SectionName = "PeerDrop:Turn";

    public string Server { get; set; } = "localhost";
    public string? Secret { get; set; }

    [Range(60, 86_400)]
    public int TtlSeconds { get; set; } = 1800;

    [Range(1, 65_535)]
    public int Port { get; set; } = 3478;

    [Range(1, 65_535)]
    public int? TlsPort { get; set; }

    public bool EnableUdp { get; set; } = true;
    public bool EnableTcp { get; set; } = true;
    public bool EnableTls { get; set; }
}

public sealed partial class PostConfigureTurnOptions(
    IConfiguration configuration,
    ILogger<PostConfigureTurnOptions> logger) : IPostConfigureOptions<TurnOptions>
{
    [LoggerMessage(Level = LogLevel.Warning, Message = "Configuration key '{LegacyKey}' is deprecated; use '{ReplacementKey}' instead.")]
    private static partial void LogDeprecatedTurnKey(ILogger logger, string legacyKey, string replacementKey);

    public void PostConfigure(string? name, TurnOptions options)
    {
        var turnSection = configuration.GetSection(TurnOptions.SectionName);

        if (string.IsNullOrWhiteSpace(turnSection[nameof(TurnOptions.Server)]))
        {
            if (configuration["PeerDrop:TurnServer"] is { Length: > 0 } legacyServer)
            {
                LogDeprecatedTurnKey(logger, "PeerDrop:TurnServer", "PeerDrop:Turn:Server");
                options.Server = legacyServer;
            }
            else if (configuration["PEERDROP_TURN_SERVER"] is { Length: > 0 } envServer)
            {
                LogDeprecatedTurnKey(logger, "PEERDROP_TURN_SERVER", "PeerDrop:Turn:Server");
                options.Server = envServer;
            }
        }

        if (string.IsNullOrEmpty(turnSection[nameof(TurnOptions.Secret)]))
        {
            if (configuration["PeerDrop:TurnSecret"] is { Length: > 0 } legacySecret)
            {
                LogDeprecatedTurnKey(logger, "PeerDrop:TurnSecret", "PeerDrop:Turn:Secret");
                options.Secret = legacySecret;
            }
            else if (configuration["PEERDROP_TURN_SECRET"] is { Length: > 0 } envSecret)
            {
                LogDeprecatedTurnKey(logger, "PEERDROP_TURN_SECRET", "PeerDrop:Turn:Secret");
                options.Secret = envSecret;
            }
        }
    }
}

public sealed class TurnOptionsValidator(IHostEnvironment environment) : IValidateOptions<TurnOptions>
{
    public const string InsecureDevelopmentSecret = "insecure_development_turn_secret_only";
    public const int MinimumProductionSecretLength = 32;

    public static bool IsReachableServer(string? server)
    {
        if (string.IsNullOrWhiteSpace(server))
        {
            return false;
        }

        var trimmed = server.Trim();
        return !trimmed.Any(char.IsWhiteSpace)
            && !trimmed.Contains('@')
            && !string.Equals(trimmed, "localhost", StringComparison.OrdinalIgnoreCase)
            && !PublicOrigin.IsLoopbackHost(trimmed);
    }

    public ValidateOptionsResult Validate(string? name, TurnOptions options)
    {
        if (!environment.IsProduction() || string.IsNullOrEmpty(options.Secret))
        {
            return ValidateOptionsResult.Success;
        }

        List<string>? failures = null;

        if (options.Secret.Length < MinimumProductionSecretLength)
        {
            (failures ??= []).Add($"PeerDrop:Turn:Secret must be at least {MinimumProductionSecretLength} characters in Production.");
        }

        if (string.Equals(options.Secret, InsecureDevelopmentSecret, StringComparison.OrdinalIgnoreCase))
        {
            (failures ??= []).Add("PeerDrop:Turn:Secret cannot use the insecure development default in Production.");
        }

        if (!IsReachableServer(options.Server))
        {
            (failures ??= []).Add("PeerDrop:Turn:Server must be a non-localhost reachable hostname or IP in Production.");
        }

        if (!options.EnableUdp && !options.EnableTcp && !options.EnableTls)
        {
            (failures ??= []).Add("PeerDrop:Turn must enable at least one transport (EnableUdp, EnableTcp, or EnableTls).");
        }

        if (options.EnableTls && options.TlsPort is null or < 1 or > 65_535)
        {
            (failures ??= []).Add("PeerDrop:Turn:TlsPort is required when PeerDrop:Turn:EnableTls is enabled.");
        }

        return failures is null
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail(failures);
    }
}
