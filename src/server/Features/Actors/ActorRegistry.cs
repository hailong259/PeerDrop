using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Actors;

public sealed record ActorIdentity(Guid ActorId, Guid CredentialId, DateTimeOffset ExpiresAt);
public sealed record IssuedCredential(ActorIdentity Identity, string Value);

public sealed class ActorRegistry(TimeProvider clock, IOptions<LimitsOptions>? limitsOptions = null)
{
    private sealed record Entry(ActorIdentity Identity, byte[] Verifier);
    private readonly LimitsOptions _limits = limitsOptions?.Value ?? new LimitsOptions();
    private readonly object gate = new();
    private readonly Dictionary<Guid, Entry> actors = [];

    public IssuedCredential Create()
    {
        lock (gate)
        {
            foreach (var id in actors.Where(p => p.Value.Identity.ExpiresAt <= clock.GetUtcNow()).Select(p => p.Key).ToArray()) actors.Remove(id);
            if (actors.Count >= _limits.MaxActors) throw new DomainException("ACTOR_CAPACITY", 429);
            return Issue(Guid.NewGuid());
        }
    }

    public ActorIdentity? Authenticate(string credential)
    {
        if (credential.Length != 76 || credential[32] != '.' || !Guid.TryParseExact(credential[..32], "N", out var id)) return null;
        var verifier = SHA256.HashData(Encoding.ASCII.GetBytes(credential[33..]));
        lock (gate)
        {
            return actors.TryGetValue(id, out var entry) && entry.Identity.ExpiresAt > clock.GetUtcNow()
                && CryptographicOperations.FixedTimeEquals(entry.Verifier, verifier) ? entry.Identity : null;
        }
    }

    public bool IsCurrent(Guid actorId, Guid credentialId)
    {
        lock (gate) return actors.TryGetValue(actorId, out var entry)
            && entry.Identity.CredentialId == credentialId && entry.Identity.ExpiresAt > clock.GetUtcNow();
    }

    public IssuedCredential Renew(Guid actorId, Guid credentialId)
    {
        lock (gate)
        {
            if (!IsCurrent(actorId, credentialId)) throw new DomainException("UNAUTHENTICATED", 401);
            return Issue(actorId);
        }
    }

    private IssuedCredential Issue(Guid actorId)
    {
        var secret = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var identity = new ActorIdentity(actorId, Guid.NewGuid(), clock.GetUtcNow() + _limits.ActorTtl);
        actors[actorId] = new(identity, SHA256.HashData(Encoding.ASCII.GetBytes(secret)));
        return new(identity, $"{actorId:N}.{secret}");
    }
}
