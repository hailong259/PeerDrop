using PeerDrop.Server.Infrastructure;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class SlidingWindowBudgetTests
{
    [Fact]
    public void TryConsume_enforces_limit_until_window_elapses()
    {
        var start = new DateTimeOffset(2026, 11, 26, 12, 0, 0, TimeSpan.Zero);
        var budget = new SlidingWindowBudget(TimeSpan.FromMinutes(1));

        Assert.True(budget.TryConsume(start, 2));
        Assert.True(budget.TryConsume(start.AddSeconds(30), 2));
        Assert.False(budget.TryConsume(start.AddSeconds(45), 2));
        Assert.Equal(2, budget.Count);

        Assert.True(budget.TryConsume(start.AddMinutes(1), 2));
        Assert.Equal(2, budget.Count);
    }

    [Fact]
    public void Trim_drops_all_expired_entries()
    {
        var start = new DateTimeOffset(2026, 11, 26, 12, 0, 0, TimeSpan.Zero);
        var budget = new SlidingWindowBudget(TimeSpan.FromSeconds(30));

        Assert.True(budget.TryConsume(start, 5));
        Assert.True(budget.TryConsume(start.AddSeconds(10), 5));

        budget.Trim(start.AddSeconds(40));
        Assert.Equal(0, budget.Count);
    }
}
