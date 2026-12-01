using System.Reflection;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.SignalR;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed partial class PeerHubContractTests
{
    [GeneratedRegex(@"export const HubMethods = \{(?<body>[\s\S]*?)\} as const;", RegexOptions.NonBacktracking)]
    private static partial Regex HubMethodsBlockRegex();

    [GeneratedRegex(@"export const HubEvents = \{(?<body>[\s\S]*?)\} as const;", RegexOptions.NonBacktracking)]
    private static partial Regex HubEventsBlockRegex();

    [GeneratedRegex(@"'([A-Za-z0-9_]+)'", RegexOptions.NonBacktracking)]
    private static partial Regex StringLiteralRegex();

    [Fact]
    public void Server_PeerHub_methods_and_IPeerClient_events_match_frontend_signalr_contract()
    {
        var repoRoot = FindRepoRoot();
        var contractPath = Path.Combine(repoRoot, "src", "web", "src", "features", "pairing", "signalr-contract.ts");
        Assert.True(File.Exists(contractPath), $"Missing frontend contract file: {contractPath}");

        var source = File.ReadAllText(contractPath);

        var methodsMatch = HubMethodsBlockRegex().Match(source);
        Assert.True(methodsMatch.Success, "Could not locate HubMethods block in signalr-contract.ts");
        var clientMethods = StringLiteralRegex()
            .Matches(methodsMatch.Groups["body"].Value)
            .Select(m => m.Groups[1].Value)
            .Order(StringComparer.Ordinal)
            .ToArray();

        var eventsMatch = HubEventsBlockRegex().Match(source);
        Assert.True(eventsMatch.Success, "Could not locate HubEvents block in signalr-contract.ts");
        var clientEvents = StringLiteralRegex()
            .Matches(eventsMatch.Groups["body"].Value)
            .Select(m => m.Groups[1].Value)
            .Order(StringComparer.Ordinal)
            .ToArray();

        var hubLifecycleOverrides = new HashSet<string>(StringComparer.Ordinal)
        {
            nameof(Hub.OnConnectedAsync),
            nameof(Hub.OnDisconnectedAsync)
        };

        var serverMethods = typeof(PeerHub)
            .GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(m => !m.IsSpecialName && !hubLifecycleOverrides.Contains(m.Name))
            .Select(m => m.Name)
            .Order(StringComparer.Ordinal)
            .ToArray();

        var serverEvents = typeof(IPeerClient)
            .GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(m => !m.IsSpecialName)
            .Select(m => m.Name)
            .Order(StringComparer.Ordinal)
            .ToArray();

        Assert.Equal(serverMethods, clientMethods);
        Assert.Equal(serverEvents, clientEvents);
    }

    [Fact]
    public async Task PeerHubErrors_filter_translates_domain_timeout_and_cancellation_to_exact_codes()
    {
        var filter = new PeerHubErrors();
        var ctx = new FakeHubInvocationContext();

        var domainEx = await Assert.ThrowsAsync<HubException>(
            () => filter.InvokeMethodAsync(ctx, _ => ValueTask.FromException<object?>(new DomainException("SESSION_FULL", 409))).AsTask());
        Assert.Equal("SESSION_FULL", domainEx.Message);

        var timeoutEx = await Assert.ThrowsAsync<HubException>(
            () => filter.InvokeMethodAsync(ctx, _ => ValueTask.FromException<object?>(new TimeoutException())).AsTask());
        Assert.Equal("PEER_UNAVAILABLE", timeoutEx.Message);

        var canceledEx = await Assert.ThrowsAsync<HubException>(
            () => filter.InvokeMethodAsync(ctx, _ => ValueTask.FromException<object?>(new OperationCanceledException())).AsTask());
        Assert.Equal("PEER_UNAVAILABLE", canceledEx.Message);
    }

    private static string FindRepoRoot([System.Runtime.CompilerServices.CallerFilePath] string sourcePath = "")
    {
        string[] roots =
        [
            AppContext.BaseDirectory,
            Directory.GetCurrentDirectory(),
            Path.GetDirectoryName(sourcePath) ?? string.Empty
        ];
        foreach (var start in roots)
        {
            if (string.IsNullOrEmpty(start))
                continue;
            var dir = new DirectoryInfo(start);
            while (dir is not null)
            {
                if (File.Exists(Path.Combine(dir.FullName, "PeerDrop.slnx")))
                    return dir.FullName;
                dir = dir.Parent;
            }
        }
        throw new InvalidOperationException("Could not locate repository root from test base directory.");
    }

    private sealed class FakeHubInvocationContext : HubInvocationContext
    {
        public FakeHubInvocationContext()
            : base(null!, null!, null!, null!, Array.Empty<object?>())
        {
        }
    }
}
