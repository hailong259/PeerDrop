using System.Collections.Concurrent;

namespace PeerDrop.Server.Tests;

public sealed class LongPollingGate(HttpMessageHandler inner) : DelegatingHandler(inner)
{
    private int hold;
    private readonly TaskCompletionSource released = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public TaskCompletionSource Blocked { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public ConcurrentQueue<int> PollStatuses { get; } = new();
    public void HoldNextPoll() => Volatile.Write(ref hold, 1);
    public void Release() { Volatile.Write(ref hold, 0); released.TrySetResult(); }
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var poll = request.Method == HttpMethod.Get && request.RequestUri!.AbsolutePath == "/hubs/peer";
        if (poll && Volatile.Read(ref hold) != 0)
        {
            Blocked.TrySetResult();
            await released.Task.WaitAsync(cancellationToken);
        }
        var response = await base.SendAsync(request, cancellationToken);
        if (poll) PollStatuses.Enqueue((int)response.StatusCode);
        return response;
    }
}
