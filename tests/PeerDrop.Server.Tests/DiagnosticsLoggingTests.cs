using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class DiagnosticsLoggingTests
{
    [Fact]
    public async Task Authorization_rejection_logs_only_code_and_internal_trace()
    {
        var logger = new CapturingLogger<ApiExceptionHandler>();
        var services = new ServiceCollection()
            .AddOptions()
            .AddLogging()
            .AddProblemDetails()
            .BuildServiceProvider();
        var handler = new ApiExceptionHandler(services.GetRequiredService<IProblemDetailsService>(), logger);

        var context = new DefaultHttpContext { TraceIdentifier = "owned-trace", RequestServices = services };
        context.Request.QueryString = new("?code=SECRET_CODE");
        context.Request.Headers.Cookie = "SECRET_CREDENTIAL";
        context.Response.Body = new MemoryStream();

        var handled = await handler.TryHandleAsync(context, new DomainException("SESSION_FULL", 409), TestContext.Current.CancellationToken);
        Assert.True(handled);
        Assert.Equal(409, context.Response.StatusCode);
        var entry = Assert.Single(logger.Entries);
        Assert.Null(entry.Exception);
        Assert.Equal("SESSION_FULL", entry.Fields["Code"]);
        Assert.Equal("owned-trace", entry.Fields["TraceId"]);
        Assert.DoesNotContain("SECRET", entry.Message);
        Assert.Equal(["Code", "TraceId", "{OriginalFormat}"], entry.Fields.Keys.Order(StringComparer.Ordinal).ToArray());
    }

    [Fact]
    public async Task Unhandled_exception_logs_exception_and_returns_500_problem_details()
    {
        var logger = new CapturingLogger<ApiExceptionHandler>();
        var services = new ServiceCollection()
            .AddOptions()
            .AddLogging()
            .AddProblemDetails(options =>
            {
                options.CustomizeProblemDetails = ctx =>
                    ctx.ProblemDetails.Extensions.TryAdd("traceId", ctx.HttpContext.TraceIdentifier);
            })
            .BuildServiceProvider();
        var handler = new ApiExceptionHandler(services.GetRequiredService<IProblemDetailsService>(), logger);

        var context = new DefaultHttpContext { TraceIdentifier = "boom-trace", RequestServices = services };
        context.Response.Body = new MemoryStream();

        var boom = new InvalidOperationException("unexpected failure");
        var handled = await handler.TryHandleAsync(context, boom, TestContext.Current.CancellationToken);
        Assert.True(handled);
        Assert.Equal(500, context.Response.StatusCode);
        Assert.StartsWith("application/problem+json", context.Response.ContentType, StringComparison.OrdinalIgnoreCase);

        var entry = Assert.Single(logger.Entries);
        Assert.Same(boom, entry.Exception);
        Assert.Equal("boom-trace", entry.Fields["TraceId"]);
    }

    [Fact]
    public async Task Antiforgery_exception_logs_warning_and_returns_403_csrf_rejected()
    {
        var logger = new CapturingLogger<ApiExceptionHandler>();
        var services = new ServiceCollection()
            .AddOptions()
            .AddLogging()
            .AddProblemDetails()
            .BuildServiceProvider();
        var handler = new ApiExceptionHandler(services.GetRequiredService<IProblemDetailsService>(), logger);

        var context = new DefaultHttpContext { TraceIdentifier = "csrf-trace", RequestServices = services };
        context.Response.Body = new MemoryStream();

        var handled = await handler.TryHandleAsync(context, new AntiforgeryValidationException("bad token"), TestContext.Current.CancellationToken);
        Assert.True(handled);
        Assert.Equal(403, context.Response.StatusCode);
        var entry = Assert.Single(logger.Entries);
        Assert.Equal("csrf-trace", entry.Fields["TraceId"]);
    }

    private sealed class CapturingLogger<T> : ILogger<T>
    {
        public List<(string Message, Exception? Exception, Dictionary<string, object?> Fields)> Entries { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => true;
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
            => Entries.Add((formatter(state, exception), exception, ((IEnumerable<KeyValuePair<string, object?>>)state!).ToDictionary()));
    }
}
