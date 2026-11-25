using System.Security.Cryptography;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Sessions;

public sealed class SessionRegistry(TimeProvider clock, PairingCodeGenerator codes, SessionOptions options)
{
    private sealed class Entry(SessionView view, Invitation invitation, DateTimeOffset now)
    {
        public SessionView View = view;
        public Invitation Invitation = invitation;
        public DateTimeOffset LastActivity = now;
        public Dictionary<Guid, JoinRequestView> Pending = [];
    }
    private readonly object gate = new();
    private readonly Dictionary<Guid, Entry> sessions = [];
    private readonly Dictionary<string, Guid> invitations = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Queue<DateTimeOffset>> budgets = new(StringComparer.Ordinal);
    internal int TrackedRateKeys { get { lock (gate) return budgets.Count; } }

    public CreateSessionReply Create(Guid ownerId, string label = "", bool directJoin = false)
    {
        lock (gate)
        {
            Sweep();
            if (sessions.Count >= options.MaxSessions) throw new DomainException("SESSION_CAPACITY", 429);
            Charge($"create:{ownerId}", 10);
            if (label.Length > 64) throw new DomainException("DEVICE_LABEL_TOO_LONG", 400);
            var view = new SessionView(Guid.NewGuid(), ownerId, null, "inviting", label.Trim(), "", directJoin);
            var invitation = NewInvitation();
            sessions.Add(view.SessionId, new(view, invitation, clock.GetUtcNow()));
            invitations.Add(invitation.Code, view.SessionId);
            return new(view, invitation);
        }
    }

    public JoinOutcome RequestJoinOutcome(Guid guestId, string code, string sourceIp = "local", string label = "")
    {
        lock (gate)
        {
            Sweep();
            Charge("join:global", 100);
            Charge($"ip:{sourceIp}", 5);
            Charge($"actor:{guestId}", 10);
            if (code.Length > 32) throw new DomainException("INVITATION_INVALID", 400);
            code = code.Trim().ToUpperInvariant();
            if (code.Length != 5 || code.Any(c => !PairingCodeGenerator.Alphabet.Contains(c)) || !invitations.TryGetValue(code, out var sessionId))
                throw new DomainException("INVITATION_INVALID", 400);
            var entry = sessions[sessionId];
            Charge($"session:{sessionId}", 10);
            if (entry.View.OwnerId == guestId) throw new DomainException("SELF_JOIN", 400);
            if (entry.View.State != "inviting") throw new DomainException("SESSION_FULL", 409);
            if (label.Length > 64) throw new DomainException("DEVICE_LABEL_TOO_LONG", 400);

            if (entry.View.DirectJoin)
            {
                entry.View = entry.View with { GuestId = guestId, GuestLabel = label.Trim(), State = "paired" };
                entry.LastActivity = clock.GetUtcNow();
                RetireInvitation(entry);
                entry.Pending.Clear();
                return new JoinOutcome(null, entry.View);
            }

            var existing = entry.Pending.Values.FirstOrDefault(p => p.GuestId == guestId);
            if (existing is not null) return new JoinOutcome(existing, null);
            if (entry.Pending.Count >= 3) throw new DomainException("PENDING_CAPACITY", 429);
            var request = new JoinRequestView(Guid.NewGuid(), sessionId, guestId,
                Convert.ToHexString(RandomNumberGenerator.GetBytes(3)), clock.GetUtcNow() + options.PendingTtl, label.Trim());
            entry.Pending.Add(request.RequestId, request);
            return new JoinOutcome(request, null);
        }
    }

    public JoinRequestView RequestJoin(Guid guestId, string code, string sourceIp = "local", string label = "")
    {
        var outcome = RequestJoinOutcome(guestId, code, sourceIp, label);
        if (outcome.Request is not null) return outcome.Request;
        throw new DomainException("SESSION_PAIRED", 409);
    }

    public SessionView Approve(Guid ownerId, Guid sessionId, Guid requestId)
    {
        lock (gate)
        {
            Sweep(); var entry = Owner(ownerId, sessionId);
            if (entry.View.State != "inviting") throw new DomainException("SESSION_FULL", 409);
            if (!entry.Pending.TryGetValue(requestId, out var pending)) throw new DomainException("REQUEST_EXPIRED", 404);
            entry.View = entry.View with { GuestId = pending.GuestId, GuestLabel = pending.Label, State = "paired" };
            entry.LastActivity = clock.GetUtcNow();
            RetireInvitation(entry);
            entry.Pending.Clear();
            return entry.View;
        }
    }

    public void Reject(Guid ownerId, Guid sessionId, Guid requestId)
    {
        lock (gate)
        {
            Sweep(); var entry = Owner(ownerId, sessionId);
            if (!entry.Pending.Remove(requestId)) throw new DomainException("REQUEST_EXPIRED", 404);
            entry.LastActivity = clock.GetUtcNow();
        }
    }

    public Invitation RefreshInvitation(Guid ownerId, Guid sessionId)
    {
        lock (gate)
        {
            Sweep(); var entry = Owner(ownerId, sessionId);
            if (entry.View.State != "inviting") throw new DomainException("SESSION_FULL", 409);
            var replacement = NewInvitation(); // Reserve a different code before retiring the previous one.
            RetireInvitation(entry);
            invitations.Add(replacement.Code, sessionId);
            entry.Invitation = replacement;
            entry.Pending.Clear();
            entry.LastActivity = clock.GetUtcNow();
            return replacement;
        }
    }

    public void Close(Guid ownerId, Guid sessionId)
    {
        lock (gate) { var entry = Owner(ownerId, sessionId); Remove(entry); }
    }

    public SessionView RequirePaired(Guid actorId, Guid sessionId)
    {
        lock (gate)
        {
            Sweep(); var entry = Find(sessionId);
            if (entry.View.OwnerId != actorId && entry.View.GuestId != actorId) throw new DomainException("NOT_A_MEMBER", 403);
            if (entry.View.State != "paired") throw new DomainException("NOT_PAIRED", 403);
            return entry.View;
        }
    }

    public SessionView? FindActive(Guid actorId, Guid? sessionId = null)
    {
        lock (gate)
        {
            Sweep();
            if (sessionId.HasValue)
            {
                if (sessions.TryGetValue(sessionId.Value, out var entry) &&
                    entry.View.State == "paired" &&
                    (entry.View.OwnerId == actorId || entry.View.GuestId == actorId))
                {
                    return entry.View;
                }
                return null;
            }

            foreach (var entry in sessions.Values)
            {
                if (entry.View.State == "paired" && (entry.View.OwnerId == actorId || entry.View.GuestId == actorId))
                {
                    return entry.View;
                }
            }
            return null;
        }
    }

    public void SweepExpired() { lock (gate) Sweep(); }

    public SessionView RequireMember(Guid actorId, Guid sessionId)
    {
        lock (gate)
        {
            Sweep(); var view = Find(sessionId).View;
            if (view.OwnerId != actorId && view.GuestId != actorId) throw new DomainException("NOT_A_MEMBER", 403);
            return view;
        }
    }

    public void Heartbeat(Guid actorId, Guid sessionId)
    {
        lock (gate) { RequireMember(actorId, sessionId); Find(sessionId).LastActivity = clock.GetUtcNow(); }
    }

    internal SessionView Snapshot(Guid sessionId) { lock (gate) { Sweep(); return Find(sessionId).View; } }
    internal JoinRequestView[] PendingForOwner(Guid ownerId, Guid sessionId)
    {
        lock (gate) { Sweep(); return Owner(ownerId, sessionId).Pending.Values.ToArray(); }
    }

    private (T Result, JoinRequestView[] Requests) MutateWithPending<T>(Guid ownerId, Guid sessionId, Func<T> mutation)
    {
        lock (gate) { Sweep(); var pending = Owner(ownerId, sessionId).Pending.Values.ToArray(); return (mutation(), pending); }
    }
    internal (SessionView Session, JoinRequestView[] Requests) ApproveWithPending(Guid ownerId, Guid sessionId, Guid requestId) =>
        MutateWithPending(ownerId, sessionId, () => Approve(ownerId, sessionId, requestId));
    internal (Invitation Invitation, JoinRequestView[] Requests) RefreshWithPending(Guid ownerId, Guid sessionId) =>
        MutateWithPending(ownerId, sessionId, () => RefreshInvitation(ownerId, sessionId));
    internal (SessionView Session, JoinRequestView[] Requests) CloseWithPending(Guid ownerId, Guid sessionId) =>
        MutateWithPending(ownerId, sessionId, () => { var view = Find(sessionId).View; Close(ownerId, sessionId); return view; });
    internal JoinRequestView RejectPending(Guid ownerId, Guid sessionId, Guid requestId)
    {
        lock (gate)
        {
            Sweep(); var entry = Owner(ownerId, sessionId);
            if (!entry.Pending.TryGetValue(requestId, out var request)) throw new DomainException("REQUEST_EXPIRED", 404);
            Reject(ownerId, sessionId, requestId); return request;
        }
    }

    private Invitation NewInvitation()
    {
        for (var attempt = 0; attempt < 32; attempt++)
        {
            var code = codes.Generate();
            if (code.Length != 5 || code.Any(c => !PairingCodeGenerator.Alphabet.Contains(c))) throw new InvalidOperationException("Invalid code generator");
            if (!invitations.ContainsKey(code)) return new(code, clock.GetUtcNow() + options.InvitationTtl);
        }
        throw new DomainException("INVITATION_CAPACITY", 429);
    }

    private Entry Find(Guid sessionId) => sessions.TryGetValue(sessionId, out var entry) ? entry : throw new DomainException("SESSION_EXPIRED", 404);
    private Entry Owner(Guid actorId, Guid sessionId)
    {
        var entry = Find(sessionId);
        if (entry.View.OwnerId != actorId) throw new DomainException("OWNER_REQUIRED", 403);
        return entry;
    }
    private void RetireInvitation(Entry entry)
    {
        if (invitations.TryGetValue(entry.Invitation.Code, out var owner) && owner == entry.View.SessionId) invitations.Remove(entry.Invitation.Code);
    }
    private void Remove(Entry entry) { RetireInvitation(entry); sessions.Remove(entry.View.SessionId); }
    private void Sweep()
    {
        var now = clock.GetUtcNow();
        foreach (var entry in sessions.Values.ToArray())
        {
            var ttl = entry.View.State == "paired" ? options.PairedIdleTtl : options.IdleTtl;
            if (now - entry.LastActivity >= ttl) { Remove(entry); continue; }
            if (entry.Invitation.ExpiresAt <= now) RetireInvitation(entry);
            foreach (var id in entry.Pending.Where(p => p.Value.ExpiresAt <= now).Select(p => p.Key).ToArray()) entry.Pending.Remove(id);
        }
        foreach (var pair in budgets.ToArray())
        {
            Trim(pair.Value, now);
            if (pair.Value.Count == 0) budgets.Remove(pair.Key);
        }
    }
    private static void Trim(Queue<DateTimeOffset> queue, DateTimeOffset now)
    {
        while (queue.TryPeek(out var timestamp) && timestamp <= now.AddMinutes(-1)) queue.Dequeue();
    }
    private void Charge(string key, int limit)
    {
        var now = clock.GetUtcNow();
        if (!budgets.TryGetValue(key, out var queue))
        {
            // At most 100 global join attempts/minute, 100 actors/sessions, and 1000 create keys.
            if (budgets.Count >= 1400) throw new DomainException("RATE_CAPACITY", 429);
            budgets.Add(key, queue = new());
        }
        Trim(queue, now);
        if (queue.Count >= limit) throw new DomainException("PAIRING_RATE_LIMITED", 429);
        queue.Enqueue(now);
    }
}
