using System.Net;
using System.Net.Sockets;

namespace PeerDrop.Server.Infrastructure;

internal static class ClientIp
{
    public static string GetPartitionKey(HttpContext context) =>
        FormatPartitionKey(context.Connection.RemoteIpAddress);

    public static string FormatPartitionKey(IPAddress? address)
    {
        if (address is null)
            return "unknown";

        if (address.IsIPv4MappedToIPv6)
            return address.MapToIPv4().ToString();

        if (address.AddressFamily == AddressFamily.InterNetworkV6)
        {
            Span<byte> bytes = stackalloc byte[16];
            if (address.TryWriteBytes(bytes, out _))
            {
                bytes[8..].Clear();
                return $"{new IPAddress(bytes)}/64";
            }
        }

        return address.ToString();
    }
}
