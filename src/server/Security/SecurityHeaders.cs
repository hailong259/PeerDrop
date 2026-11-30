using System.Globalization;
using Microsoft.Extensions.Options;

namespace PeerDrop.Server.Security;

public sealed class SecurityHeadersOptions
{
    public const string SectionName = "PeerDrop:Security";

    public TimeSpan HstsMaxAge { get; set; } = TimeSpan.FromDays(1);
}

public sealed class SecurityHeadersOptionsValidator : IValidateOptions<SecurityHeadersOptions>
{
    public ValidateOptionsResult Validate(string? name, SecurityHeadersOptions options)
    {
        if (options.HstsMaxAge <= TimeSpan.Zero)
        {
            return ValidateOptionsResult.Fail($"{nameof(SecurityHeadersOptions.HstsMaxAge)} must be positive.");
        }

        return ValidateOptionsResult.Success;
    }
}

public sealed class SecurityHeaders(
    RequestDelegate next,
    PublicOrigin origin,
    IOptions<SecurityHeadersOptions> securityOptions)
{
    private readonly string _csp = BuildCsp(origin);
    private readonly string? _hsts = origin.IsHttps
        ? $"max-age={(long)securityOptions.Value.HstsMaxAge.TotalSeconds}"
        : null;

    public async Task InvokeAsync(HttpContext context)
    {
        ApplyHeaders(context.Response);
        await next(context);
        if (!context.Response.HasStarted)
        {
            ApplyHeaders(context.Response);
        }
    }

    private void ApplyHeaders(HttpResponse response)
    {
        var headers = response.Headers;
        headers.ContentSecurityPolicy = _csp;
        headers.XContentTypeOptions = "nosniff";
        headers["Referrer-Policy"] = "no-referrer";
        headers["Permissions-Policy"] = "camera=(self), screen-wake-lock=(self), clipboard-write=(self), geolocation=()";
        headers["Cross-Origin-Opener-Policy"] = "same-origin";
        if (_hsts is not null)
        {
            headers["Strict-Transport-Security"] = _hsts;
        }
    }

    private static string BuildCsp(PublicOrigin origin)
    {
        var wsScheme = origin.IsHttps ? "wss" : "ws";
        var wsOrigin = string.Create(CultureInfo.InvariantCulture, $"{wsScheme}://{origin.Address.Authority}");
        return $"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src blob:; frame-src blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; connect-src 'self' {wsOrigin}";
    }
}
