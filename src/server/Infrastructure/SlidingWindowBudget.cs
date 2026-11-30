namespace PeerDrop.Server.Infrastructure;

public sealed class SlidingWindowBudget(TimeSpan window)
{
    private readonly Queue<DateTimeOffset> _events = [];

    public int Count => _events.Count;

    public bool CanConsume(DateTimeOffset now, int limit)
    {
        Trim(now);
        return _events.Count < limit;
    }

    public bool TryConsume(DateTimeOffset now, int limit)
    {
        Trim(now);
        if (_events.Count >= limit)
        {
            return false;
        }

        _events.Enqueue(now);
        return true;
    }

    public void Trim(DateTimeOffset now)
    {
        var cutoff = now - window;
        while (_events.TryPeek(out var timestamp) && timestamp <= cutoff)
        {
            _events.Dequeue();
        }
    }
}
