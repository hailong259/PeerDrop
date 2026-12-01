using System.Diagnostics.Metrics;

namespace PeerDrop.Server.Infrastructure;

public sealed class PeerDropMetrics : IDisposable
{
    public const string MeterName = "PeerDrop";

    private readonly Meter _meter;
    private readonly Counter<long> _rateLimitRejected;
    private readonly Counter<long> _notificationTimeouts;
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

    public void RecordNotificationTimeout() => _notificationTimeouts.Add(1);

    public void Dispose() => _meter.Dispose();
}
