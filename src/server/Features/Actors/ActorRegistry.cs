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
    private sealed class Entry(ActorIdentity identity, byte[] verifier, DateTimeOffset createdAt)
    {
        public ActorIdentity Identity { get; } = identity;
        public byte[] Verifier { get; } = verifier;
        public DateTimeOffset CreatedAt { get; } = createdAt;
        public bool HasConnected { get; set; }
        public DateTimeOffset? LastDisconnectedAt { get; set; }
    }

    private readonly LimitsOptions _limits = limitsOptions?.Value ?? new LimitsOptions();
    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, Entry> _actors = [];

    public IssuedCredential Create()
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            var nearCapacity = _actors.Count * 5 >= _limits.MaxActors * 4;
            foreach (var id in _actors.Where(p => IsEvictableOnCreate(p.Value, now, nearCapacity)).Select(p => p.Key).ToArray()) _actors.Remove(id);
            if (_actors.Count >= _limits.MaxActors)
            {
                var oldestDisconnected = _actors
                    .Where(p => p.Value.LastDisconnectedAt is not null)
                    .OrderBy(p => p.Value.LastDisconnectedAt!.Value)
                    .Select(p => p.Key)
                    .FirstOrDefault();
                if (oldestDisconnected != Guid.Empty)
                    _actors.Remove(oldestDisconnected);
            }
            if (_actors.Count >= _limits.MaxActors) throw new DomainException("ACTOR_CAPACITY", 429);
            return Issue(Guid.NewGuid(), hasConnected: false);
        }
    }

    public ActorIdentity? Authenticate(string credential)
    {
        if (credential.Length != 76 || credential[32] != '.' || !Guid.TryParseExact(credential[..32], "N", out var id)) return null;
        var verifier = SHA256.HashData(Encoding.ASCII.GetBytes(credential[33..]));
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            return _actors.TryGetValue(id, out var entry) && entry.Identity.ExpiresAt > now
                && CryptographicOperations.FixedTimeEquals(entry.Verifier, verifier) ? entry.Identity : null;
        }
    }

    public bool IsCurrent(Guid actorId, Guid credentialId)
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            return _actors.TryGetValue(actorId, out var entry)
                && entry.Identity.CredentialId == credentialId && entry.Identity.ExpiresAt > now;
        }
    }

    public void MarkConnected(Guid actorId)
    {
        lock (_gate)
        {
            if (_actors.TryGetValue(actorId, out var entry))
            {
                entry.HasConnected = true;
                entry.LastDisconnectedAt = null;
            }
        }
    }

    public void MarkDisconnected(Guid actorId)
    {
        lock (_gate)
        {
            if (_actors.TryGetValue(actorId, out var entry))
            {
                entry.LastDisconnectedAt = clock.GetUtcNow();
            }
        }
    }

    public IssuedCredential Renew(Guid actorId, Guid credentialId)
    {
        lock (_gate)
        {
            if (!IsCurrent(actorId, credentialId)) throw new DomainException("UNAUTHENTICATED", 401);
            var wasConnected = _actors.TryGetValue(actorId, out var existing) && existing.HasConnected;
            var disconnectedAt = existing?.LastDisconnectedAt;
            return Issue(actorId, wasConnected, disconnectedAt);
        }
    }

    private bool IsEvictableOnCreate(Entry entry, DateTimeOffset now, bool nearCapacity) =>
        entry.Identity.ExpiresAt <= now
        || (nearCapacity && !entry.HasConnected && now >= entry.CreatedAt + _limits.UnconnectedActorTtl)
        || (nearCapacity && entry.LastDisconnectedAt is DateTimeOffset disc && now >= disc + _limits.UnconnectedActorTtl);

    private IssuedCredential Issue(Guid actorId, bool hasConnected, DateTimeOffset? lastDisconnectedAt = null)
    {
        var now = clock.GetUtcNow();
        var secret = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var identity = new ActorIdentity(actorId, Guid.NewGuid(), now + _limits.ActorTtl);
        _actors[actorId] = new Entry(identity, SHA256.HashData(Encoding.ASCII.GetBytes(secret)), now)
        {
            HasConnected = hasConnected,
            LastDisconnectedAt = lastDisconnectedAt
        };
        return new(identity, $"{actorId:N}.{secret}");
    }
}
