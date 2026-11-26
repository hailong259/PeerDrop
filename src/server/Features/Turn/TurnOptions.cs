namespace PeerDrop.Server.Features.Turn;

public sealed class TurnOptions
{
    public string Server { get; set; } = "localhost";
    public string? Secret { get; set; }
    public int TtlSeconds { get; set; } = 1800;
}
