using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class DiagnosticsLoggingTests
{
    [Fact]
    public async Task Authorization_rejection_logs_only_code_and_internal_trace()
    {
        var logger = new CapturingLogger<ApiErrors>();
        var context = new DefaultHttpContext { TraceIdentifier = "owned-trace" };
        context.Request.QueryString = new("?code=SECRET_CODE");
        context.Request.Headers.Cookie = "SECRET_CREDENTIAL";
        context.Response.Body = new MemoryStream();
        await new ApiErrors(_ => throw new DomainException("SESSION_FULL", 409), logger).InvokeAsync(context);
        Assert.Equal(409, context.Response.StatusCode);
        var entry = Assert.Single(logger.Entries);
        Assert.Null(entry.Exception);
        Assert.Equal("SESSION_FULL", entry.Fields["Code"]);
        Assert.Equal("owned-trace", entry.Fields["TraceId"]);
        Assert.DoesNotContain("SECRET", entry.Message);
        Assert.Equal(["Code", "TraceId", "{OriginalFormat}"], entry.Fields.Keys.Order(StringComparer.Ordinal).ToArray());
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
