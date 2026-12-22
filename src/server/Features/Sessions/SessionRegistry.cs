using System.Security.Cryptography;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Features.Sessions;

public sealed partial class SessionRegistry
{
    private sealed class Entry(SessionView view, Invitation invitation, DateTimeOffset now)
    {
        public SessionView View = view;
        public Invitation Invitation = invitation;
        public DateTimeOffset LastActivity = now;
        public Dictionary<Guid, JoinRequestView> Pending = [];
    }

    private readonly TimeProvider clock;
    private readonly PairingCodeGenerator codes;
    private readonly SessionOptions options;
    private readonly LimitsOptions _limits;
    private readonly PeerDropMetrics? _metrics;
    private readonly ILogger<SessionRegistry> _logger;
    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, Entry> _sessions = [];
    private readonly Dictionary<string, Guid> _invitations = new(StringComparer.Ordinal);
    private readonly Dictionary<string, SlidingWindowBudget> _budgets = new(StringComparer.Ordinal);
    private DateTimeOffset _globalLimitLogUntil = DateTimeOffset.MinValue;

    [LoggerMessage(Level = LogLevel.Warning, Message = "Global pairing join rate budget ({Limit}/min) exhausted")]
    private static partial void LogGlobalJoinRateLimited(ILogger logger, int limit);

    [ActivatorUtilitiesConstructor]
    public SessionRegistry(
        TimeProvider clock,
        PairingCodeGenerator codes,
        IOptions<SessionOptions> sessionOptions,
        IOptions<LimitsOptions> limitsOptions,
        PeerDropMetrics? metrics = null,
        ILogger<SessionRegistry>? logger = null)
    {
        this.clock = clock;
        this.codes = codes;
        this.options = sessionOptions.Value;
        _limits = limitsOptions.Value;
        _metrics = metrics;
        _logger = logger ?? NullLogger<SessionRegistry>.Instance;
    }

    public SessionRegistry(TimeProvider clock, PairingCodeGenerator codes, SessionOptions options)
        : this(clock, codes, Options.Create(options), Options.Create(new LimitsOptions()))
    {
    }

    internal int ActiveSessionCount
    {
        get { lock (_gate) return _sessions.Count; }
    }

    internal int TrackedRateKeys
    {
        get { lock (_gate) return _budgets.Count; }
    }

    public CreateSessionReply Create(Guid ownerId, string label = "", bool directJoin = false)
    {
        lock (_gate)
        {
            Sweep();
            if (_sessions.Count >= options.MaxSessions)
                throw new DomainException("SESSION_CAPACITY", 429);

            Charge($"create:{ownerId}", _limits.SessionCreatePerActorPerMinute);
            var cleanLabel = ValidateAndTrimLabel(label);
            var view = new SessionView(Guid.NewGuid(), ownerId, null, SessionState.Inviting, cleanLabel, "", directJoin);
            var invitation = NewInvitation();
            _sessions.Add(view.SessionId, new(view, invitation, clock.GetUtcNow()));
            _invitations.Add(invitation.Code, view.SessionId);
            return new(view, invitation);
        }
    }

    public JoinOutcome RequestJoinOutcome(Guid guestId, string code, string sourceIp = "local", string label = "")
    {
        lock (_gate)
        {
            Sweep();
            EnsureCanCharge($"ip:{sourceIp}", _limits.JoinPerIpPerMinute);
            EnsureCanCharge($"actor:{guestId}", _limits.JoinPerActorPerMinute);
            EnsureCanCharge(
                "join:global",
                _limits.JoinGlobalPerMinute,
                "pairing-global",
                LogGlobalJoinRateLimitedOncePerWindow);
            Charge($"ip:{sourceIp}", _limits.JoinPerIpPerMinute);
            Charge($"actor:{guestId}", _limits.JoinPerActorPerMinute);
            Charge(
                "join:global",
                _limits.JoinGlobalPerMinute,
                "pairing-global",
                LogGlobalJoinRateLimitedOncePerWindow);

            var normalizedCode = NormalizeCode(code);
            if (!_invitations.TryGetValue(normalizedCode, out var sessionId))
                throw new DomainException("INVITATION_INVALID", 400);

            var entry = _sessions[sessionId];
            Charge($"session:{sessionId}", _limits.JoinPerSessionPerMinute);
            if (entry.View.OwnerId == guestId)
                throw new DomainException("SELF_JOIN", 400);
            if (entry.View.State != SessionState.Inviting)
                throw new DomainException("SESSION_FULL", 409);

            var cleanLabel = ValidateAndTrimLabel(label);
            if (entry.View.DirectJoin)
            {
                entry.View = entry.View with { GuestId = guestId, GuestLabel = cleanLabel, State = SessionState.Paired };
                entry.LastActivity = clock.GetUtcNow();
                RetireInvitation(entry);
                entry.Pending.Clear();
                return new JoinOutcome(null, entry.View);
            }

            var existing = entry.Pending.Values.FirstOrDefault(p => p.GuestId == guestId);
            if (existing is not null)
                return new JoinOutcome(existing, null);

            if (entry.Pending.Count >= _limits.MaxPendingPerSession)
                throw new DomainException("PENDING_CAPACITY", 429);

            var request = new JoinRequestView(
                Guid.NewGuid(),
                sessionId,
                guestId,
                Convert.ToHexString(RandomNumberGenerator.GetBytes(3)),
                clock.GetUtcNow() + options.PendingTtl,
                cleanLabel);
            entry.Pending.Add(request.RequestId, request);
            return new JoinOutcome(request, null);
        }
    }

    public JoinRequestView RequestJoin(Guid guestId, string code, string sourceIp = "local", string label = "")
    {
        var outcome = RequestJoinOutcome(guestId, code, sourceIp, label);
        return outcome.Request ?? throw new DomainException("SESSION_PAIRED", 409);
    }

    public SessionView Approve(Guid ownerId, Guid sessionId, Guid requestId)
    {
        lock (_gate)
        {
            Sweep();
            var entry = Owner(ownerId, sessionId);
            if (entry.View.State != SessionState.Inviting)
                throw new DomainException("SESSION_FULL", 409);
            if (!entry.Pending.TryGetValue(requestId, out var pending))
                throw new DomainException("REQUEST_EXPIRED", 404);

            entry.View = entry.View with { GuestId = pending.GuestId, GuestLabel = pending.Label, State = SessionState.Paired };
            entry.LastActivity = clock.GetUtcNow();
            RetireInvitation(entry);
            entry.Pending.Clear();
            return entry.View;
        }
    }

    public void Reject(Guid ownerId, Guid sessionId, Guid requestId)
    {
        lock (_gate)
        {
            Sweep();
            var entry = Owner(ownerId, sessionId);
            if (!entry.Pending.Remove(requestId))
                throw new DomainException("REQUEST_EXPIRED", 404);
            entry.LastActivity = clock.GetUtcNow();
        }
    }

    public Invitation RefreshInvitation(Guid ownerId, Guid sessionId)
    {
        lock (_gate)
        {
            Sweep();
            var entry = Owner(ownerId, sessionId);
            if (entry.View.State != SessionState.Inviting)
                throw new DomainException("SESSION_FULL", 409);

            var replacement = NewInvitation(); // Reserve a different code before retiring the previous one.
            RetireInvitation(entry);
            _invitations.Add(replacement.Code, sessionId);
            entry.Invitation = replacement;
            entry.Pending.Clear();
            entry.LastActivity = clock.GetUtcNow();
            return replacement;
        }
    }

    public void Close(Guid ownerId, Guid sessionId)
    {
        lock (_gate)
        {
            var entry = Owner(ownerId, sessionId);
            Remove(entry);
        }
    }

    public SessionView RequirePaired(Guid actorId, Guid sessionId)
    {
        lock (_gate)
        {
            var entry = FindLive(sessionId);
            if (entry.View.OwnerId != actorId && entry.View.GuestId != actorId)
                throw new DomainException("NOT_A_MEMBER", 403);
            if (entry.View.State != SessionState.Paired)
                throw new DomainException("NOT_PAIRED", 403);
            return entry.View;
        }
    }

    public SessionView? FindActive(Guid actorId, Guid? sessionId = null)
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            if (sessionId.HasValue)
            {
                if (_sessions.TryGetValue(sessionId.Value, out var entry)
                    && !IsExpiredAndRemove(entry, now)
                    && entry.View.State == SessionState.Paired
                    && (entry.View.OwnerId == actorId || entry.View.GuestId == actorId))
                {
                    return entry.View;
                }

                return null;
            }

            foreach (var entry in _sessions.Values.ToArray())
            {
                if (IsExpiredAndRemove(entry, now))
                    continue;
                if (entry.View.State == SessionState.Paired && (entry.View.OwnerId == actorId || entry.View.GuestId == actorId))
                {
                    return entry.View;
                }
            }

            return null;
        }
    }

    public void SweepExpired()
    {
        lock (_gate) Sweep();
    }

    public bool TryGetMember(Guid actorId, Guid sessionId, out SessionView? session)
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            if (_sessions.TryGetValue(sessionId, out var entry)
                && !IsExpiredAndRemove(entry, now)
                && (entry.View.OwnerId == actorId || entry.View.GuestId == actorId))
            {
                session = entry.View;
                return true;
            }

            session = null;
            return false;
        }
    }

    public SessionView RequireMember(Guid actorId, Guid sessionId)
    {
        lock (_gate)
        {
            var view = FindLive(sessionId).View;
            if (view.OwnerId != actorId && view.GuestId != actorId)
                throw new DomainException("NOT_A_MEMBER", 403);
            return view;
        }
    }

    public void Heartbeat(Guid actorId, Guid sessionId)
    {
        lock (_gate)
        {
            var entry = FindLive(sessionId);
            if (entry.View.OwnerId != actorId && entry.View.GuestId != actorId)
                throw new DomainException("NOT_A_MEMBER", 403);
            entry.LastActivity = clock.GetUtcNow();
        }
    }

    internal bool TryGetSnapshot(Guid sessionId, out SessionView? view)
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            if (_sessions.TryGetValue(sessionId, out var entry) && !IsExpiredAndRemove(entry, now))
            {
                view = entry.View;
                return true;
            }

            view = null;
            return false;
        }
    }

    internal SessionView Snapshot(Guid sessionId)
    {
        lock (_gate)
        {
            return FindLive(sessionId).View;
        }
    }

    internal JoinRequestView[] PendingForOwner(Guid ownerId, Guid sessionId)
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            var entry = OwnerLive(ownerId, sessionId, now);
            PruneExpiredPending(entry, now);
            return [.. entry.Pending.Values];
        }
    }

    private (T Result, JoinRequestView[] Requests) MutateWithPending<T>(Guid ownerId, Guid sessionId, Func<T> mutation)
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            var entry = OwnerLive(ownerId, sessionId, now);
            PruneExpiredPending(entry, now);
            var pending = entry.Pending.Values.ToArray();
            return (mutation(), pending);
        }
    }

    internal (SessionView Session, JoinRequestView[] Requests) ApproveWithPending(Guid ownerId, Guid sessionId, Guid requestId) =>
        MutateWithPending(ownerId, sessionId, () => Approve(ownerId, sessionId, requestId));

    internal (Invitation Invitation, JoinRequestView[] Requests) RefreshWithPending(Guid ownerId, Guid sessionId) =>
        MutateWithPending(ownerId, sessionId, () => RefreshInvitation(ownerId, sessionId));

    internal (SessionView Session, JoinRequestView[] Requests) CloseWithPending(Guid ownerId, Guid sessionId) =>
        MutateWithPending(ownerId, sessionId, () =>
        {
            var view = Find(sessionId).View;
            Close(ownerId, sessionId);
            return view;
        });

    internal JoinRequestView RejectPending(Guid ownerId, Guid sessionId, Guid requestId)
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            var entry = OwnerLive(ownerId, sessionId, now);
            PruneExpiredPending(entry, now);
            if (!entry.Pending.TryGetValue(requestId, out var request))
                throw new DomainException("REQUEST_EXPIRED", 404);
            Reject(ownerId, sessionId, requestId);
            return request;
        }
    }

    private string ValidateAndTrimLabel(string label)
    {
        if (label.Length > _limits.MaxLabelLength)
            throw new DomainException("DEVICE_LABEL_TOO_LONG", 400);
        return label.Trim();
    }

    private static string NormalizeCode(string code)
    {
        if (code.Length > 32)
            throw new DomainException("INVITATION_INVALID", 400);
        var normalized = code.Trim().ToUpperInvariant();
        if (normalized.Length != 5 || normalized.Any(c => !PairingCodeGenerator.Alphabet.Contains(c)))
            throw new DomainException("INVITATION_INVALID", 400);
        return normalized;
    }

    private Invitation NewInvitation()
    {
        for (var attempt = 0; attempt < 32; attempt++)
        {
            var code = codes.Generate();
            if (code.Length != 5 || code.Any(c => !PairingCodeGenerator.Alphabet.Contains(c)))
                throw new InvalidOperationException("Invalid code generator");
            if (!_invitations.ContainsKey(code))
                return new(code, clock.GetUtcNow() + options.InvitationTtl);
        }

        throw new DomainException("INVITATION_CAPACITY", 429);
    }

    private Entry Find(Guid sessionId) =>
        _sessions.TryGetValue(sessionId, out var entry)
            ? entry
            : throw new DomainException("SESSION_EXPIRED", 404);

    private Entry FindLive(Guid sessionId)
    {
        var now = clock.GetUtcNow();
        if (!_sessions.TryGetValue(sessionId, out var entry) || IsExpiredAndRemove(entry, now))
            throw new DomainException("SESSION_EXPIRED", 404);
        return entry;
    }

    private Entry OwnerLive(Guid actorId, Guid sessionId, DateTimeOffset now)
    {
        if (!_sessions.TryGetValue(sessionId, out var entry) || IsExpiredAndRemove(entry, now))
            throw new DomainException("SESSION_EXPIRED", 404);
        if (entry.View.OwnerId != actorId)
            throw new DomainException("OWNER_REQUIRED", 403);
        return entry;
    }

    private bool IsExpiredAndRemove(Entry entry, DateTimeOffset now)
    {
        var ttl = entry.View.State == SessionState.Paired ? options.PairedIdleTtl : options.IdleTtl;
        if (now - entry.LastActivity >= ttl)
        {
            Remove(entry);
            return true;
        }
        return false;
    }

    private static void PruneExpiredPending(Entry entry, DateTimeOffset now)
    {
        if (entry.Pending.Count == 0) return;
        List<Guid>? expired = null;
        foreach (var pair in entry.Pending)
        {
            if (pair.Value.ExpiresAt <= now)
                (expired ??= []).Add(pair.Key);
        }
        if (expired is null) return;
        foreach (var id in expired)
            entry.Pending.Remove(id);
    }

    private Entry Owner(Guid actorId, Guid sessionId)
    {
        var entry = Find(sessionId);
        if (entry.View.OwnerId != actorId)
            throw new DomainException("OWNER_REQUIRED", 403);
        return entry;
    }

    private void RetireInvitation(Entry entry)
    {
        if (_invitations.TryGetValue(entry.Invitation.Code, out var owner) && owner == entry.View.SessionId)
            _invitations.Remove(entry.Invitation.Code);
    }

    private void Remove(Entry entry)
    {
        RetireInvitation(entry);
        _sessions.Remove(entry.View.SessionId);
    }

    private void Sweep()
    {
        var now = clock.GetUtcNow();
        foreach (var entry in _sessions.Values.ToArray())
        {
            var ttl = entry.View.State == SessionState.Paired ? options.PairedIdleTtl : options.IdleTtl;
            if (now - entry.LastActivity >= ttl)
            {
                Remove(entry);
                continue;
            }

            if (entry.Invitation.ExpiresAt <= now)
                RetireInvitation(entry);

            foreach (var id in entry.Pending.Where(p => p.Value.ExpiresAt <= now).Select(p => p.Key).ToArray())
                entry.Pending.Remove(id);
        }

        foreach (var pair in _budgets.ToArray())
        {
            pair.Value.Trim(now);
            if (pair.Value.Count == 0)
                _budgets.Remove(pair.Key);
        }
    }

    // Called under _gate. Every rejection is counted by the metric, but the warning is written at most once
    // per rate window so a distributed flood cannot amplify itself into the logs.
    private void LogGlobalJoinRateLimitedOncePerWindow()
    {
        var now = clock.GetUtcNow();
        if (now < _globalLimitLogUntil)
            return;
        _globalLimitLogUntil = now + _limits.RateWindow;
        LogGlobalJoinRateLimited(_logger, _limits.JoinGlobalPerMinute);
    }

    private void EnsureCanCharge(string key, int limit, string policy = "pairing-registry", Action? onRejected = null)
    {
        var now = clock.GetUtcNow();
        if (_budgets.TryGetValue(key, out var budget) && !budget.CanConsume(now, limit))
        {
            _metrics?.RecordRateLimitRejected(policy);
            onRejected?.Invoke();
            throw new DomainException("PAIRING_RATE_LIMITED", 429);
        }
    }

    private void Charge(string key, int limit, string policy = "pairing-registry", Action? onRejected = null)
    {
        var now = clock.GetUtcNow();
        if (!_budgets.TryGetValue(key, out var budget))
        {
            // Cap tracked rate-limit keys according to LimitsOptions.MaxRateKeys.
            if (_budgets.Count >= _limits.MaxRateKeys)
                throw new DomainException("RATE_CAPACITY", 429);
            _budgets.Add(key, budget = new(_limits.RateWindow));
        }

        if (!budget.TryConsume(now, limit))
        {
            _metrics?.RecordRateLimitRejected(policy);
            onRejected?.Invoke();
            throw new DomainException("PAIRING_RATE_LIMITED", 429);
        }
    }
}
