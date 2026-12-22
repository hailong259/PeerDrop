using System.Diagnostics.Metrics;

namespace PeerDrop.Server.Infrastructure;

public sealed class PeerDropMetrics : IDisposable
{
    public const string MeterName = "PeerDrop";

    private readonly Meter _meter;
    private readonly Counter<long> _rateLimitRejected;
    private readonly Counter<long> _notificationTimeouts;
    private readonly Counter<long> _signalingAttempts;
    private readonly Counter<long> _turnCredentialsIssued;
    private readonly Counter<long> _bindingsReplaced;
    private readonly Lock _gate = new();
    private Func<int>? _sessionsCountProvider;
    private Func<int>? _bindingsCountProvider;
    private bool _sessionsGaugeRegistered;
    private bool _bindingsGaugeRegistered;

    public PeerDropMetrics(IMeterFactory meterFactory)
    {
        _meter = meterFactory.Create(MeterName);
        _rateLimitRejected = _meter.CreateCounter<long>(
            "peerdrop.ratelimit.rejected",
            unit: "{request}",
            description: "Number of requests rejected by rate limiting policies.");
        _notificationTimeouts = _meter.CreateCounter<long>(
            "peerdrop.notifications.timeout",
            unit: "{notification}",
            description: "Number of control notifications cancelled due to send timeout.");
        _signalingAttempts = _meter.CreateCounter<long>(
            "peerdrop.signaling.attempts",
            unit: "{attempt}",
            description: "Number of WebRTC negotiation attempts started.");
        _turnCredentialsIssued = _meter.CreateCounter<long>(
            "peerdrop.turn.credentials.issued",
            unit: "{credential}",
            description: "Number of TURN REST API credentials issued.");
        _bindingsReplaced = _meter.CreateCounter<long>(
            "peerdrop.bindings.replaced",
            unit: "{binding}",
            description: "Number of SignalR connection bindings replaced by a newer socket.");
    }

    public void ObserveActiveSessions(Func<int> provider)
    {
        lock (_gate)
        {
            _sessionsCountProvider = provider;
            if (!_sessionsGaugeRegistered)
            {
                _sessionsGaugeRegistered = true;
                _meter.CreateObservableGauge(
                    "peerdrop.sessions.active",
                    () => _sessionsCountProvider?.Invoke() ?? 0,
                    unit: "{session}",
                    description: "Current number of active pairing sessions.");
            }
        }
    }

    public void ObserveActiveBindings(Func<int> provider)
    {
        lock (_gate)
        {
            _bindingsCountProvider = provider;
            if (!_bindingsGaugeRegistered)
            {
                _bindingsGaugeRegistered = true;
                _meter.CreateObservableGauge(
                    "peerdrop.bindings.active",
                    () => _bindingsCountProvider?.Invoke() ?? 0,
                    unit: "{binding}",
                    description: "Current number of active SignalR connection bindings.");
            }
        }
    }

    public void RecordRateLimitRejected(string policy) =>
        _rateLimitRejected.Add(1, new KeyValuePair<string, object?>("policy", policy));

    public void RecordNotificationTimeout(string kind = "unknown") =>
        _notificationTimeouts.Add(1, new KeyValuePair<string, object?>("kind", kind));

    public void RecordSignalingAttempt() => _signalingAttempts.Add(1);

    public void RecordTurnCredentialIssued() => _turnCredentialsIssued.Add(1);

    public void RecordBindingReplaced() => _bindingsReplaced.Add(1);

    public void Dispose() => _meter.Dispose();
}
