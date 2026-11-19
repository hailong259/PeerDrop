using Microsoft.AspNetCore.WebUtilities;

namespace PeerDrop.Server.Security;

public sealed class PublicOrigin
{
    private PublicOrigin(Uri address) => Address = address;

    public Uri Address { get; }
    public bool IsHttps => Address.Scheme == Uri.UriSchemeHttps;
    public string Origin => Address.GetLeftPart(UriPartial.Authority);
    public string ActorCookieName => IsHttps ? "__Host-peerdrop" : "peerdrop-http";
    public string CsrfCookieName => IsHttps ? "__Host-peerdrop-xsrf" : "peerdrop-http-xsrf";

    public static PublicOrigin Parse(string? value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var address)
            || (address.Scheme != Uri.UriSchemeHttp && address.Scheme != Uri.UriSchemeHttps)
            || address.Host.Length == 0 || address.AbsolutePath != "/"
            || !HasOnlyAuthority(value!))
            throw new InvalidOperationException("PeerDrop:PublicOrigin must be an HTTP or HTTPS origin.");

        return new PublicOrigin(new Uri(address.GetLeftPart(UriPartial.Authority)));
    }

    public bool MatchesHost(HostString host)
    {
        var requestHost = host.Host.Trim('[', ']');
        var configHost = Address.IdnHost.Trim('[', ']');
        var portMatches = (host.Port ?? (IsHttps ? 443 : 80)) == Address.Port;
        if (!portMatches) return false;

        if (string.Equals(requestHost, configHost, StringComparison.OrdinalIgnoreCase))
            return true;

        return IsLoopbackHost(configHost) && IsLoopbackHost(requestHost);
    }

    public static bool IsLoopbackHost(string host)
    {
        if (string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase)) return true;
        return System.Net.IPAddress.TryParse(host, out var ip) && System.Net.IPAddress.IsLoopback(ip);
    }

    public string InvitationUrl(string code) => QueryHelpers.AddQueryString(Origin + "/", "code", code);

    private static bool HasOnlyAuthority(string value)
    {
        if (value.Any(char.IsWhiteSpace) || value.IndexOfAny(['?', '#', '\\', '@']) >= 0)
            return false;

        var separator = value.IndexOf("://", StringComparison.Ordinal);
        if (separator < 0) return false;
        var path = value.IndexOf('/', separator + 3);
        return path < 0 || path == value.Length - 1;
    }
}
