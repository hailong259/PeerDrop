using Microsoft.AspNetCore.Antiforgery;

namespace PeerDrop.Server.Infrastructure;

public sealed class DomainException(string code, int statusCode) : Exception(code)
{
    public string Code { get; } = code;
    public int StatusCode { get; } = statusCode;
}

public sealed class ApiErrors(RequestDelegate next, ILogger<ApiErrors> logger)
{
    public async Task InvokeAsync(HttpContext context)
    {
        try { await next(context); }
        catch (DomainException error)
        {
            logger.LogInformation("Request rejected: {Code}; trace {TraceId}", error.Code, context.TraceIdentifier);
            await Reply(context, error.StatusCode, error.Code);
        }
        catch (AntiforgeryValidationException) { await Reply(context, 403, "CSRF_REJECTED"); }
        catch (Exception) when (!context.Response.HasStarted)
        {
            logger.LogError("Request failed; trace {TraceId}", context.TraceIdentifier);
            await Reply(context, 500, "INTERNAL_ERROR");
        }
    }
    private static Task Reply(HttpContext context, int status, string code)
    {
        context.Response.StatusCode = status;
        return context.Response.WriteAsJsonAsync(new { code, message = code });
    }
}
