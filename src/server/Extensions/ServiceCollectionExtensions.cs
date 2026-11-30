using System.Net;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;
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

        services.AddAuthentication(ActorAuthentication.SchemeName)
            .AddScheme<AuthenticationSchemeOptions, ActorAuthentication>(ActorAuthentication.SchemeName, _ => { });
        services.AddAuthorization();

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
}
