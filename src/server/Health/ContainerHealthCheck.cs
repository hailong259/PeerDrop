using System.Net.Security;
using System.Security.Cryptography.X509Certificates;

namespace PeerDrop.Server.Health;

/// <summary>
/// Probes the running server's liveness endpoint for container healthchecks without requiring curl or a shell.
/// </summary>
internal static class ContainerHealthCheck
{
    public static Uri ResolveLiveUri(string? urlsValue)
    {
        var raw = (urlsValue ?? string.Empty)
            .Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .FirstOrDefault();

        if (string.IsNullOrWhiteSpace(raw))
        {
            return new Uri("http://127.0.0.1:8080/health/live");
        }

        // Normalize wildcard bind hosts (http://+:8080, https://[::]:8080, http://0.0.0.0:8080) to loopback.
        var normalized = raw
            .Replace("://+:", "://127.0.0.1:", StringComparison.Ordinal)
            .Replace("://*:", "://127.0.0.1:", StringComparison.Ordinal)
            .Replace("://0.0.0.0:", "://127.0.0.1:", StringComparison.Ordinal)
            .Replace("://[::]:", "://127.0.0.1:", StringComparison.Ordinal);

        if (!Uri.TryCreate(normalized, UriKind.Absolute, out var baseUri) ||
            (baseUri.Scheme != Uri.UriSchemeHttp && baseUri.Scheme != Uri.UriSchemeHttps))
        {
            return new Uri("http://127.0.0.1:8080/health/live");
        }

        return new Uri(baseUri, "/health/live");
    }

    public static async Task<int> RunAsync(
        Uri liveUri,
        HttpMessageInvoker? invoker = null,
        string? configuredCertificatePath = null,
        CancellationToken cancellationToken = default)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        cts.CancelAfter(TimeSpan.FromSeconds(4));

        HttpMessageInvoker? ownedInvoker = null;
        if (invoker is null)
        {
            var handler = CreateLoopbackHandler(liveUri, configuredCertificatePath);
            ownedInvoker = new HttpClient(handler, disposeHandler: true);
            invoker = ownedInvoker;
        }

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, liveUri);
            using var response = await invoker.SendAsync(request, cts.Token);
            return response.IsSuccessStatusCode ? 0 : 1;
        }
        catch
        {
            return 1;
        }
        finally
        {
            ownedInvoker?.Dispose();
        }
    }

    public static Uri ResolveLiveUriFromEnvironment(Func<string, string?> getEnvironmentVariable)
    {
        var urls = FirstNonEmpty(
            getEnvironmentVariable("URLS"),
            getEnvironmentVariable("ASPNETCORE_URLS"));
        if (urls is not null)
        {
            return ResolveLiveUri(urls);
        }

        var httpPort = FirstPort(getEnvironmentVariable("ASPNETCORE_HTTP_PORTS"));
        if (httpPort is not null)
        {
            return new Uri($"http://127.0.0.1:{httpPort.Value}/health/live");
        }

        var httpsPort = FirstPort(getEnvironmentVariable("ASPNETCORE_HTTPS_PORTS"));
        if (httpsPort is not null)
        {
            return new Uri($"https://127.0.0.1:{httpsPort.Value}/health/live");
        }

        return new Uri("http://127.0.0.1:8080/health/live");
    }

    public static Task<int> RunFromEnvironmentAsync(CancellationToken cancellationToken = default)
    {
        var certPath = FirstNonEmpty(
            Environment.GetEnvironmentVariable("Kestrel__Certificates__Default__Path"),
            Environment.GetEnvironmentVariable("ASPNETCORE_Kestrel__Certificates__Default__Path"));
        return RunAsync(
            ResolveLiveUriFromEnvironment(Environment.GetEnvironmentVariable),
            configuredCertificatePath: certPath,
            cancellationToken: cancellationToken);
    }

    private static string? FirstNonEmpty(params string?[] values) =>
        values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v));

    private static int? FirstPort(string? portsValue)
    {
        if (string.IsNullOrWhiteSpace(portsValue))
        {
            return null;
        }

        foreach (var token in portsValue.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (int.TryParse(token, out var port) && port is > 0 and <= 65535)
            {
                return port;
            }
        }

        return null;
    }

    private static SocketsHttpHandler CreateLoopbackHandler(Uri liveUri, string? configuredCertificatePath)
    {
        var handler = new SocketsHttpHandler();
        if (liveUri.Scheme != Uri.UriSchemeHttps || string.IsNullOrWhiteSpace(configuredCertificatePath))
        {
            return handler;
        }

        if (!File.Exists(configuredCertificatePath))
        {
            return handler;
        }

        var expectedCert = X509CertificateLoader.LoadCertificateFromFile(configuredCertificatePath);
        var expectedThumbprint = expectedCert.Thumbprint;
        expectedCert.Dispose();

        handler.SslOptions = new SslClientAuthenticationOptions
        {
            RemoteCertificateValidationCallback = (_, certificate, _, sslPolicyErrors) =>
            {
                if (sslPolicyErrors == SslPolicyErrors.None)
                {
                    return true;
                }

                if (certificate is null)
                {
                    return false;
                }

                using var presented = new X509Certificate2(certificate);
                return string.Equals(presented.Thumbprint, expectedThumbprint, StringComparison.OrdinalIgnoreCase);
            }
        };

        return handler;
    }
}
