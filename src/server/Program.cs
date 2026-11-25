using System.Net;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.SignalR;
using PeerDrop.Server.Features.Actors;
using PeerDrop.Server.Features.Sessions;
using PeerDrop.Server.Features.Signaling;
using PeerDrop.Server.Features.Turn;
using PeerDrop.Server.Infrastructure;
using PeerDrop.Server.Security;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddSingleton(services =>
    PublicOrigin.Parse(services.GetRequiredService<IConfiguration>()["PeerDrop:PublicOrigin"]));
builder.Services.AddSingleton<TimeProvider>(services =>
{
    var file = services.GetRequiredService<IConfiguration>()["PeerDrop:TestClockFile"];
    if (file is null) return TimeProvider.System;
    if (!services.GetRequiredService<IHostEnvironment>().IsEnvironment("Testing")) throw new InvalidOperationException("TEST_CLOCK_REQUIRES_TESTING");
    return new FileOffsetTimeProvider(file);
});
builder.Services.AddSingleton<ActorRegistry>();
builder.Services.Configure<PeerDrop.Server.Features.Sessions.SessionOptions>(builder.Configuration.GetSection("PeerDrop:Sessions"));
builder.Services.AddSingleton(sp => sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<PeerDrop.Server.Features.Sessions.SessionOptions>>().Value);
builder.Services.AddSingleton<PairingCodeGenerator>();
builder.Services.AddSingleton<SessionRegistry>();
builder.Services.AddHostedService<SessionCleanupService>();
var dataProtection = builder.Services.AddDataProtection().SetApplicationName("PeerDrop");
var dataProtectionKeysDir = builder.Configuration["PeerDrop:DataProtectionKeysDir"];
if (!string.IsNullOrWhiteSpace(dataProtectionKeysDir))
{
    Directory.CreateDirectory(dataProtectionKeysDir);
    dataProtection.PersistKeysToFileSystem(new DirectoryInfo(dataProtectionKeysDir));
}
builder.Services.AddAntiforgery();
builder.Services.AddOptions<AntiforgeryOptions>().Configure<PublicOrigin>((options, origin) =>
{
    options.HeaderName = "X-CSRF-TOKEN";
    options.Cookie.Name = origin.CsrfCookieName;
    options.Cookie.SecurePolicy = origin.IsHttps ? CookieSecurePolicy.Always : CookieSecurePolicy.None;
    options.Cookie.HttpOnly = true;
    options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.Path = "/";
});
builder.Services.AddAuthentication(ActorAuthentication.SchemeName).AddScheme<AuthenticationSchemeOptions, ActorAuthentication>(ActorAuthentication.SchemeName, _ => { });
builder.Services.AddAuthorization();
builder.Services.AddSignalR(options =>
{
    options.MaximumReceiveMessageSize = 96 * 1024;
    options.MaximumParallelInvocationsPerClient = 1;
    options.KeepAliveInterval = TimeSpan.FromSeconds(15);
    options.ClientTimeoutInterval = TimeSpan.FromSeconds(90);
    options.AddFilter<PeerHubErrors>();
});
builder.Services.AddSingleton<SignalingOptions>();
builder.Services.AddSingleton<SignalRConnections>();
builder.Services.AddOptions<ForwardedHeadersOptions>().Configure<PublicOrigin, IConfiguration>((options, origin, configuration) =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedHost;
    options.ForwardLimit = 1;
    options.AllowedHosts.Add(origin.Address.Host);
    foreach (var address in configuration.GetSection("PeerDrop:TrustedProxies").Get<string[]>() ?? [])
    {
        if (!IPAddress.TryParse(address, out var proxy))
            throw new InvalidOperationException("PeerDrop:TrustedProxies must contain IP addresses.");
        options.KnownProxies.Add(proxy);
    }
});
var app = builder.Build();
if (app.Configuration["PeerDrop:TestClockFile"] is not null && !app.Environment.IsEnvironment("Testing")) throw new InvalidOperationException("TEST_CLOCK_REQUIRES_TESTING");
_ = app.Services.GetRequiredService<PublicOrigin>();
var stunUrls = (app.Configuration.GetSection("PeerDrop:StunUrls").Get<string[]>() ?? []).Distinct(StringComparer.Ordinal).ToArray();
if (stunUrls.Any(url => (!url.StartsWith("stun:", StringComparison.OrdinalIgnoreCase) && !url.StartsWith("stuns:", StringComparison.OrdinalIgnoreCase))
    || url.IndexOf(':') == url.Length - 1 || url.Any(char.IsWhiteSpace) || url.Contains('@')))
    throw new InvalidOperationException("STUN_ONLY: only STUN URLs without credentials are permitted");
app.UseMiddleware<ApiErrors>();
app.UseForwardedHeaders();
if (Directory.Exists(app.Environment.WebRootPath))
{
    app.UseDefaultFiles();
    app.UseStaticFiles();
}
app.UseWebSockets();
app.UseAuthentication();
app.UseMiddleware<OriginAndCsrf>();
app.UseAuthorization();
var instanceId = Guid.TryParse(app.Configuration["PeerDrop:InstanceId"], out var configuredInstance) ? configuredInstance : Guid.NewGuid();
app.MapGet("/health/ready", () => new { service = "PeerDrop", instanceId });
app.MapGet("/health/diag", (SignalRConnections connections) => connections.GetDiagnostics());
app.MapActors();
app.MapGet("/api/connection-config", () => new { iceServers = stunUrls.Select(url => new { urls = new[] { url } }).ToArray(), iceTransportPolicy = "all" }).RequireAuthorization();
app.MapSessions();
app.MapTurnCredentials();
app.MapHub<PeerHub>("/hubs/peer", options =>
{
    options.ApplicationMaxBufferSize = 96 * 1024;
    options.TransportMaxBufferSize = 96 * 1024;
});
app.Run();
public partial class Program;
