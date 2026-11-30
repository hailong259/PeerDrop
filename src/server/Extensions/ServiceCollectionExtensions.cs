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
        services.AddSingleton(sp =>
            PublicOrigin.Parse(sp.GetRequiredService<IConfiguration>()["PeerDrop:PublicOrigin"]));

        services.AddSingleton<TimeProvider>(sp =>
        {
            var file = sp.GetRequiredService<IConfiguration>()["PeerDrop:TestClockFile"];
            if (file is null)
                return TimeProvider.System;
            if (!sp.GetRequiredService<IHostEnvironment>().IsEnvironment("Testing"))
                throw new InvalidOperationException("TEST_CLOCK_REQUIRES_TESTING");
            return new FileOffsetTimeProvider(file);
        });

        services.AddSingleton<ActorRegistry>();
        services.Configure<SessionOpts>(configuration.GetSection("PeerDrop:Sessions"));
        services.AddSingleton(sp => sp.GetRequiredService<IOptions<SessionOpts>>().Value);
        services.Configure<TurnOptions>(options =>
        {
            var turnSection = configuration.GetSection("PeerDrop:Turn");
            options.Server = turnSection["Server"]
                ?? configuration["PeerDrop:TurnServer"]
                ?? configuration["PEERDROP_TURN_SERVER"]
                ?? "localhost";
            options.Secret = turnSection["Secret"]
                ?? configuration["PeerDrop:TurnSecret"]
                ?? configuration["PEERDROP_TURN_SECRET"];
            if (int.TryParse(turnSection["TtlSeconds"], out var ttl) && ttl > 0)
                options.TtlSeconds = ttl;
        });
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
            options.MaximumReceiveMessageSize = 96 * 1024;
            options.MaximumParallelInvocationsPerClient = 1;
            options.KeepAliveInterval = TimeSpan.FromSeconds(15);
            options.ClientTimeoutInterval = TimeSpan.FromSeconds(90);
            options.AddFilter<PeerHubErrors>();
        });

        services.AddSingleton<SignalingOptions>();
        services.AddSingleton<SignalRConnections>();

        services.AddOptions<ForwardedHeadersOptions>().Configure<PublicOrigin, IConfiguration>((options, origin, config) =>
        {
            options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedHost;
            options.ForwardLimit = 1;
            options.AllowedHosts.Add(origin.Address.Host);
            foreach (var address in config.GetSection("PeerDrop:TrustedProxies").Get<string[]>() ?? [])
            {
                if (!IPAddress.TryParse(address, out var proxy))
                    throw new InvalidOperationException("PeerDrop:TrustedProxies must contain IP addresses.");
                options.KnownProxies.Add(proxy);
            }
        });

        return services;
    }
}
