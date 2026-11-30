using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;

namespace PeerDrop.Server.Features.Turn;

public sealed class TurnOptions
{
    public const string SectionName = "PeerDrop:Turn";

    public string Server { get; set; } = "localhost";
    public string? Secret { get; set; }

    [Range(60, 86_400)]
    public int TtlSeconds { get; set; } = 1800;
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
