using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;

namespace PeerDrop.Server.Infrastructure;

public sealed partial class ApiExceptionHandler(
    IProblemDetailsService problemDetailsService,
    ILogger<ApiExceptionHandler> logger) : IExceptionHandler
{
    [LoggerMessage(Level = LogLevel.Information, Message = "Request rejected: {Code}; trace {TraceId}")]
    private static partial void LogRequestRejected(ILogger logger, string code, string traceId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Antiforgery validation failed; trace {TraceId}")]
    private static partial void LogCsrfRejected(ILogger logger, string traceId);

    [LoggerMessage(Level = LogLevel.Error, Message = "Request failed; trace {TraceId}")]
    private static partial void LogRequestFailed(ILogger logger, Exception error, string traceId);

    public async ValueTask<bool> TryHandleAsync(
        HttpContext httpContext,
        Exception exception,
        CancellationToken cancellationToken)
    {
        if (httpContext.Response.HasStarted)
        {
            return false;
        }

        int status;
        string code;
        switch (exception)
        {
            case DomainException domainError:
                LogRequestRejected(logger, domainError.Code, httpContext.TraceIdentifier);
                status = domainError.StatusCode;
                code = domainError.Code;
                break;

            case AntiforgeryValidationException:
                LogCsrfRejected(logger, httpContext.TraceIdentifier);
                status = StatusCodes.Status403Forbidden;
                code = "CSRF_REJECTED";
                break;

            default:
                LogRequestFailed(logger, exception, httpContext.TraceIdentifier);
                status = StatusCodes.Status500InternalServerError;
                code = "INTERNAL_ERROR";
                break;
        }

        httpContext.Response.StatusCode = status;
        return await problemDetailsService.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = httpContext,
            Exception = exception,
            ProblemDetails = new ProblemDetails
            {
                Status = status,
                Title = code,
                Extensions = { ["code"] = code }
            }
        });
    }
}
