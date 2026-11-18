using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Security;

namespace PeerDrop.Server.Features.Actors;

public sealed class ActorAuthentication(IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger, UrlEncoder encoder, ActorRegistry registry, PublicOrigin origin)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string SchemeName = "PeerDropActor";
    public const string CredentialClaim = "peerdrop:credential";

    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!Request.Cookies.TryGetValue(origin.ActorCookieName, out var value)) return Task.FromResult(AuthenticateResult.NoResult());
        var actor = registry.Authenticate(value);
        return Task.FromResult(actor is null ? AuthenticateResult.Fail("Invalid actor credential")
            : AuthenticateResult.Success(new AuthenticationTicket(Principal(actor), SchemeName)));
    }

    public static ClaimsPrincipal Principal(ActorIdentity actor) => new(new ClaimsIdentity([
        new Claim(ClaimTypes.NameIdentifier, actor.ActorId.ToString()),
        new Claim(CredentialClaim, actor.CredentialId.ToString())
    ], SchemeName));

    public static Guid ActorId(ClaimsPrincipal user) => Guid.Parse(user.FindFirstValue(ClaimTypes.NameIdentifier)!);
    public static Guid CredentialId(ClaimsPrincipal user) => Guid.Parse(user.FindFirstValue(CredentialClaim)!);
}
