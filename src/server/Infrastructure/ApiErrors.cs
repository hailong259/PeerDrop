using Microsoft.AspNetCore.Antiforgery;

namespace PeerDrop.Server.Infrastructure;

public sealed class DomainException(string code, int statusCode) : Exception(code)
{
    public string Code { get; } = code;
    public int StatusCode { get; } = statusCode;
}

public sealed partial class ApiErrors(RequestDelegate next, ILogger<ApiErrors> logger)
{
    [LoggerMessage(Level = LogLevel.Information, Message = "Request rejected: {Code}; trace {TraceId}")]
    private static partial void LogRequestRejected(ILogger logger, string code, string traceId);

    [LoggerMessage(Level = LogLevel.Error, Message = "Request failed; trace {TraceId}")]
    private static partial void LogRequestFailed(ILogger logger, string traceId);

    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await next(context);
        }
        catch (DomainException error)
        {
            LogRequestRejected(logger, error.Code, context.TraceIdentifier);
            await Reply(context, error.StatusCode, error.Code);
        }
        catch (AntiforgeryValidationException)
        {
            await Reply(context, 403, "CSRF_REJECTED");
        }
        catch (Exception) when (!context.Response.HasStarted)
        {
            LogRequestFailed(logger, context.TraceIdentifier);
            await Reply(context, 500, "INTERNAL_ERROR");
        }
    }

    private static Task Reply(HttpContext context, int status, string code)
    {
        context.Response.StatusCode = status;
        return context.Response.WriteAsJsonAsync(new { code, message = code });
    }
}
