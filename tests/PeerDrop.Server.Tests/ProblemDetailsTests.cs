using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Integration")]
public sealed class ProblemDetailsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Domain_exception_returns_problem_details_with_top_level_code_and_trace_id()
    {
        await using var app = new ServerFixture();
        var actor = await app.CreateActorAsync();

        using var response = await actor.Client.PostAsJsonAsync("/api/join-requests", new { code = "ZZZZZ" }, Token);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);

        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("INVITATION_INVALID", body.GetProperty("code").GetString());
        Assert.False(string.IsNullOrWhiteSpace(body.GetProperty("traceId").GetString()));
    }

    [Fact]
    public async Task Antiforgery_failure_returns_problem_details_with_csrf_rejected_and_logs()
    {
        await using var app = new ServerFixture();
        var actor = await app.CreateActorAsync();
        actor.Client.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");

        using var response = await actor.Client.PostAsJsonAsync("/api/sessions", new { }, Token);
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);

        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("CSRF_REJECTED", body.GetProperty("code").GetString());
        Assert.False(string.IsNullOrWhiteSpace(body.GetProperty("traceId").GetString()));
        Assert.Contains("Antiforgery validation failed", app.Logs.Text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Endpoint_status_errors_return_problem_details_with_code()
    {
        await using var app = new ServerFixture();

        using var noHeaderClient = app.NewClient();
        noHeaderClient.DefaultRequestHeaders.Remove("X-PeerDrop-Bootstrap");
        using var noHeader = await noHeaderClient.PostAsJsonAsync("/api/actor", new { }, Token);
        Assert.Equal(HttpStatusCode.Forbidden, noHeader.StatusCode);
        Assert.Equal("application/problem+json", noHeader.Content.Headers.ContentType?.MediaType);
        Assert.Equal("BOOTSTRAP_HEADER_REQUIRED", (await noHeader.Content.ReadFromJsonAsync<JsonElement>(Token)).GetProperty("code").GetString());

        using var wrongMedia = await app.NewClient().PostAsync("/api/actor", new StringContent("{}"), Token);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, wrongMedia.StatusCode);
        Assert.Equal("application/problem+json", wrongMedia.Content.Headers.ContentType?.MediaType);
        Assert.Equal("UNSUPPORTED_MEDIA_TYPE", (await wrongMedia.Content.ReadFromJsonAsync<JsonElement>(Token)).GetProperty("code").GetString());

        var actor = await app.CreateActorAsync();
        using var noSession = await actor.Client.GetAsync("/api/sessions/current", Token);
        Assert.Equal(HttpStatusCode.NotFound, noSession.StatusCode);
        Assert.Equal("application/problem+json", noSession.Content.Headers.ContentType?.MediaType);
        var sessionBody = await noSession.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("NO_ACTIVE_SESSION", sessionBody.GetProperty("code").GetString());
        Assert.False(string.IsNullOrWhiteSpace(sessionBody.GetProperty("traceId").GetString()));
    }

    [Fact]
    public async Task Unhandled_exception_returns_500_problem_details_and_logs_exception()
    {
        var exceptionLogger = new ExceptionCaptureProvider();
        await using var app = new ServerFixture();
        await using var factory = app.WithWebHostBuilder(builder =>
        {
            builder.ConfigureLogging(logging => logging.AddProvider(exceptionLogger));
            builder.ConfigureServices(services => services.AddTransient<IStartupFilter, ThrowingRouteFilter>());
        });

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/test-boom", Token);
        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);

        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Token);
        Assert.Equal("INTERNAL_ERROR", body.GetProperty("code").GetString());
        Assert.False(string.IsNullOrWhiteSpace(body.GetProperty("traceId").GetString()));

        var logged = Assert.Single(exceptionLogger.Exceptions, ex => ex.Message == "boom-500");
        Assert.IsType<InvalidOperationException>(logged);
    }

    private sealed class ThrowingRouteFilter : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            next(app);
            app.Map("/test-boom", branch => branch.Run(_ => throw new InvalidOperationException("boom-500")));
        };
    }

    private sealed class ExceptionCaptureProvider : ILoggerProvider
    {
        public List<Exception> Exceptions { get; } = [];
        public ILogger CreateLogger(string categoryName) => new Logger(this);
        public void Dispose() { }

        private sealed class Logger(ExceptionCaptureProvider owner) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
            public bool IsEnabled(LogLevel logLevel) => true;
            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
            {
                if (exception is not null)
                {
                    lock (owner.Exceptions) owner.Exceptions.Add(exception);
                }
            }
        }
    }
}
