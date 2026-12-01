using System.Net.Http.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using System.Collections.Concurrent;

namespace PeerDrop.Server.Tests;
public sealed record TestActor(HttpClient Client, Guid ActorId, string CsrfToken, string Cookie, string CookieHeader);
public sealed class ServerFixture : WebApplicationFactory<Program>
{
    public const string Origin = "https://localhost:5173";
    public string ConfiguredOrigin => ConfigurationOverrides.GetValueOrDefault("PeerDrop:PublicOrigin") ?? Origin;
    public string EnvironmentName { get; init; } = "Testing";
    public LogLevel MinimumLogLevel { get; init; } = LogLevel.Information;
    public FakeTimeProvider Clock { get; } = new(DateTimeOffset.UtcNow);
    public TestLogCapture Logs { get; } = new();
    public Dictionary<string,string?> ConfigurationOverrides { get; } = new();
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment(EnvironmentName);
        builder.ConfigureLogging(logging => { logging.ClearProviders(); logging.AddProvider(Logs); logging.SetMinimumLevel(MinimumLogLevel); });
        builder.ConfigureAppConfiguration((_, config) => config
            .AddInMemoryCollection(new Dictionary<string,string?> { ["PeerDrop:PublicOrigin"] = Origin })
            .AddInMemoryCollection(ConfigurationOverrides));
        builder.ConfigureServices(services => { services.RemoveAll<TimeProvider>(); services.AddSingleton<TimeProvider>(Clock); });
    }
    public HttpClient NewClient()
    {
        var client = CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri(ConfiguredOrigin), AllowAutoRedirect = false, HandleCookies = true });
        client.DefaultRequestHeaders.Add("Origin", ConfiguredOrigin);
        client.DefaultRequestHeaders.Add("X-PeerDrop-Bootstrap", "1");
        return client;
    }
    public async Task<TestActor> CreateActorAsync()
    {
        var client = NewClient();
        var response = await client.PostAsJsonAsync("/api/actor", new { }); response.EnsureSuccessStatusCode();
        var actor = (await response.Content.ReadFromJsonAsync<ActorReply>())!;
        client.DefaultRequestHeaders.Add("X-CSRF-TOKEN", actor.CsrfToken);
        var name = new Uri(ConfiguredOrigin).Scheme == "https" ? "__Host-peerdrop" : "peerdrop-http";
        var cookie = response.Headers.GetValues("Set-Cookie").Single(v => v.StartsWith(name + "=", StringComparison.Ordinal)).Split(';')[0];
        var allCookies = string.Join("; ", response.Headers.GetValues("Set-Cookie").Select(value => value.Split(';')[0]));
        return new(client, actor.ActorId, actor.CsrfToken, cookie, allCookies);
    }
    private sealed record ActorReply(Guid ActorId, string CsrfToken);
}

public sealed record CapturedLogEntry(string Category, LogLevel Level, string Message);

public sealed class TestLogCapture : ILoggerProvider
{
    private readonly ConcurrentQueue<string> messages = new();
    public ConcurrentQueue<CapturedLogEntry> Entries { get; } = new();
    public string Text => string.Join('\n', messages);
    public ILogger CreateLogger(string categoryName) => new CaptureLogger(this, categoryName);
    public void Dispose() { }
    private sealed class CaptureLogger(TestLogCapture owner, string category) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => true;
        public void Log<TState>(LogLevel level, EventId eventId, TState state, Exception? error, Func<TState, Exception?, string> formatter)
        {
            var text = formatter(state, error);
            owner.messages.Enqueue(text);
            owner.Entries.Enqueue(new(category, level, text));
            while (owner.messages.Count > 1000) owner.messages.TryDequeue(out _);
            while (owner.Entries.Count > 1000) owner.Entries.TryDequeue(out _);
        }
    }
}
