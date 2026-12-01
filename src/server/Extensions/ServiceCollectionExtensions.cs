using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;
using OpenTelemetry;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Features.Turn;
using PeerDrop.Server.Infrastructure;
using PeerDrop.Server.Security;
using SessionOpts = PeerDrop.Server.Features.Sessions.SessionOptions;

namespace PeerDrop.Server.Extensions;

public static class ServiceCollectionExtensions
{
    public static IServiceCollection AddPeerDropServices(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<PeerDropOptions>()
            .BindConfiguration(PeerDropOptions.SectionName)
            .ValidateDataAnnotations()
            .ValidateOnStart();
        services.AddSingleton<IValidateOptions<PeerDropOptions>, PeerDropOptionsValidator>();

        services.AddOptions<LimitsOptions>()
            .BindConfiguration(LimitsOptions.SectionName)
            .ValidateDataAnnotations()
            .ValidateOnStart();
        services.AddSingleton<IValidateOptions<LimitsOptions>, LimitsOptionsValidator>();

        services.AddOptions<SessionOpts>()
            .BindConfiguration(SessionOpts.SectionName)
            .ValidateDataAnnotations()
            .ValidateOnStart();
        services.AddSingleton<IValidateOptions<SessionOpts>, SessionOptionsValidator>();

        services.AddOptions<SignalingOptions>()
            .BindConfiguration(SignalingOptions.SectionName)
            .ValidateDataAnnotations()
            .ValidateOnStart();
        services.AddSingleton<IValidateOptions<SignalingOptions>, SignalingOptionsValidator>();

        services.AddOptions<TurnOptions>()
            .BindConfiguration(TurnOptions.SectionName)
            .ValidateDataAnnotations()
            .ValidateOnStart();
        services.AddSingleton<IPostConfigureOptions<TurnOptions>, PostConfigureTurnOptions>();
        services.AddSingleton<IValidateOptions<TurnOptions>, TurnOptionsValidator>();

        services.AddOptions<SecurityHeadersOptions>()
            .BindConfiguration(SecurityHeadersOptions.SectionName)
            .ValidateDataAnnotations()
            .ValidateOnStart();
        services.AddSingleton<IValidateOptions<SecurityHeadersOptions>, SecurityHeadersOptionsValidator>();

        services.AddSingleton(sp =>
            PublicOrigin.Parse(sp.GetRequiredService<IOptions<PeerDropOptions>>().Value.PublicOrigin));

        services.AddSingleton<TimeProvider>(sp =>
        {
            var file = sp.GetRequiredService<IOptions<PeerDropOptions>>().Value.TestClockFile;
            if (file is null)
                return TimeProvider.System;
            if (!sp.GetRequiredService<IHostEnvironment>().IsEnvironment("Testing"))
                throw new InvalidOperationException("TEST_CLOCK_REQUIRES_TESTING");
            return new FileOffsetTimeProvider(file);
        });

        services.AddSingleton<PeerDropMetrics>();

        var otel = services.AddOpenTelemetry()
            .ConfigureResource(resource => resource.AddService("PeerDrop"))
            .WithMetrics(metrics => metrics
                .AddAspNetCoreInstrumentation()
                .AddMeter("Microsoft.AspNetCore.SignalR.Server")
                .AddMeter(PeerDropMetrics.MeterName))
            .WithTracing(tracing => tracing
                .AddAspNetCoreInstrumentation()
                .AddSource("Microsoft.AspNetCore.SignalR.Server"));

        if (!string.IsNullOrWhiteSpace(configuration["OTEL_EXPORTER_OTLP_ENDPOINT"]))
        {
            otel.UseOtlpExporter();
        }

        services.AddSingleton<ActorRegistry>();
        services.AddSingleton<PairingCodeGenerator>();
        services.AddSingleton<SessionRegistry>();
        services.AddSingleton<SessionCleanupService>();
        services.AddHostedService(sp => sp.GetRequiredService<SessionCleanupService>());
        services.AddHealthChecks().AddCheck<PeerDropReadinessCheck>("peerdrop_ready", tags: ["ready"]);

        var dataProtection = services.AddDataProtection().SetApplicationName("PeerDrop");
        var dataProtectionKeysDir = configuration["PeerDrop:DataProtectionKeysDir"];
        if (!string.IsNullOrWhiteSpace(dataProtectionKeysDir))
        {
            Directory.CreateDirectory(dataProtectionKeysDir);
            dataProtection.PersistKeysToFileSystem(new DirectoryInfo(dataProtectionKeysDir));
        }

        services.AddAntiforgery();
        services.AddOptions<AntiforgeryOptions>().Configure<PublicOrigin>((options, origin) =>
        {
            options.HeaderName = "X-CSRF-TOKEN";
            options.Cookie.Name = origin.CsrfCookieName;
            options.Cookie.SecurePolicy = origin.IsHttps ? CookieSecurePolicy.Always : CookieSecurePolicy.None;
            options.Cookie.HttpOnly = true;
            options.Cookie.SameSite = SameSiteMode.Strict;
            options.Cookie.Path = "/";
        });

        services.AddProblemDetails(options =>
        {
            options.CustomizeProblemDetails = context =>
            {
                context.ProblemDetails.Extensions.TryAdd("traceId", context.HttpContext.TraceIdentifier);
            };
        });
        services.AddExceptionHandler<ApiExceptionHandler>();

        services.AddAuthentication(ActorAuthentication.SchemeName)
            .AddScheme<AuthenticationSchemeOptions, ActorAuthentication>(ActorAuthentication.SchemeName, _ => { });
        services.AddAuthorization();

        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.OnRejected = async (context, cancellationToken) =>
            {
                var retryAfterSeconds = context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter)
                    ? Math.Max(1, (int)Math.Ceiling(retryAfter.TotalSeconds))
                    : 60;
                context.HttpContext.Response.Headers.RetryAfter = retryAfterSeconds.ToString(CultureInfo.InvariantCulture);
                var policy = context.HttpContext.GetEndpoint()?.Metadata.GetMetadata<EnableRateLimitingAttribute>()?.PolicyName ?? "unknown";
                context.HttpContext.RequestServices.GetService<PeerDropMetrics>()?.RecordRateLimitRejected(policy);
                var problemDetails = context.HttpContext.RequestServices.GetRequiredService<IProblemDetailsService>();
                await problemDetails.TryWriteAsync(new ProblemDetailsContext
                {
                    HttpContext = context.HttpContext,
                    ProblemDetails =
                    {
                        Status = StatusCodes.Status429TooManyRequests,
                        Title = "RATE_LIMITED",
                        Extensions = { ["code"] = "RATE_LIMITED" }
                    }
                });
            };

            options.AddPolicy("actor-create", httpContext =>
            {
                var limits = httpContext.RequestServices.GetRequiredService<IOptions<LimitsOptions>>().Value;
                var key = GetClientIpPartitionKey(httpContext);
                return RateLimitPartition.GetFixedWindowLimiter(
                    key,
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = limits.ActorCreatePermitLimit,
                        Window = limits.ActorCreateWindow,
                        QueueLimit = 0,
                        AutoReplenishment = true
                    });
            });

            options.AddPolicy("pairing", httpContext =>
            {
                var limits = httpContext.RequestServices.GetRequiredService<IOptions<LimitsOptions>>().Value;
                var key = GetClientIpPartitionKey(httpContext);
                return RateLimitPartition.GetFixedWindowLimiter(
                    key,
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = limits.PairingPermitLimit,
                        Window = limits.PairingWindow,
                        QueueLimit = 0,
                        AutoReplenishment = true
                    });
            });

            options.AddPolicy("turn-credentials", httpContext =>
            {
                var limits = httpContext.RequestServices.GetRequiredService<IOptions<LimitsOptions>>().Value;
                var key = httpContext.User.Identity?.IsAuthenticated == true
                    ? $"actor:{ActorAuthentication.ActorId(httpContext.User):N}"
                    : $"ip:{GetClientIpPartitionKey(httpContext)}";
                return RateLimitPartition.GetFixedWindowLimiter(
                    key,
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = limits.TurnCredentialsPermitLimit,
                        Window = limits.TurnCredentialsWindow,
                        QueueLimit = 0,
                        AutoReplenishment = true
                    });
            });
        });

        services.AddSignalR(options =>
        {
            options.MaximumParallelInvocationsPerClient = 1;
            options.KeepAliveInterval = TimeSpan.FromSeconds(15);
            options.ClientTimeoutInterval = TimeSpan.FromSeconds(90);
            options.AddFilter<PeerHubErrors>();
        });
        services.AddOptions<HubOptions>().Configure<IOptions<LimitsOptions>>((options, limits) =>
        {
            options.MaximumReceiveMessageSize = limits.Value.MaxHubMessageBytes;
        });

        services.AddSingleton<ConnectionTracker>();
        services.AddSingleton<NegotiationCoordinator>();
        services.AddSingleton<PermitIssuer>();
        services.AddSingleton<SignalRConnections>();

        services.AddOptions<ForwardedHeadersOptions>().Configure<PublicOrigin, IOptions<PeerDropOptions>>((options, origin, peerDrop) =>
        {
            options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedHost;
            options.ForwardLimit = 1;
            options.AllowedHosts.Add(origin.Address.Host);
            foreach (var address in peerDrop.Value.TrustedProxies)
            {
                if (IPAddress.TryParse(address, out var proxy))
                    options.KnownProxies.Add(proxy);
            }
        });

        return services;
    }

    internal static string GetClientIpPartitionKey(HttpContext context) =>
        FormatIpPartitionKey(context.Connection.RemoteIpAddress);

    internal static string FormatIpPartitionKey(IPAddress? address)
    {
        if (address is null)
            return "unknown";

        if (address.IsIPv4MappedToIPv6)
            return address.MapToIPv4().ToString();

        if (address.AddressFamily == AddressFamily.InterNetworkV6)
        {
            Span<byte> bytes = stackalloc byte[16];
            if (address.TryWriteBytes(bytes, out _))
            {
                bytes[8..].Clear();
                return $"{new IPAddress(bytes)}/64";
            }
        }

        return address.ToString();
    }
}
