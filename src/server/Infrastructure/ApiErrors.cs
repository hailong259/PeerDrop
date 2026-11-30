namespace PeerDrop.Server.Infrastructure;

public sealed class DomainException(string code, int statusCode) : Exception(code)
{
    public string Code { get; } = code;
    public int StatusCode { get; } = statusCode;
}
