using System.Net;
using PeerDrop.Server.Health;

namespace PeerDrop.Server.Tests;

[Trait("Layer", "Unit")]
public sealed class ContainerHealthCheckTests
{
    [Theory]
    [InlineData(null, "http://127.0.0.1:8080/health/live")]
    [InlineData("", "http://127.0.0.1:8080/health/live")]
    [InlineData("http://+:8080", "http://127.0.0.1:8080/health/live")]
    [InlineData("https://+:8443;http://+:8080", "https://127.0.0.1:8443/health/live")]
    [InlineData("http://[::]:9090", "http://127.0.0.1:9090/health/live")]
    [InlineData("http://*:5080", "http://127.0.0.1:5080/health/live")]
    [InlineData("not-a-valid-url", "http://127.0.0.1:8080/health/live")]
    public void ResolveLiveUri_NormalizesConfiguredUrls(string? rawUrls, string expectedUri)
    {
        var actual = ContainerHealthCheck.ResolveLiveUri(rawUrls);
        Assert.Equal(expectedUri, actual.ToString());
    }

    [Fact]
    public async Task RunAsync_ReturnsZeroOnSuccessAndOneOnFailure()
    {
        var liveUri = new Uri("http://127.0.0.1:8080/health/live");
        var ct = TestContext.Current.CancellationToken;

        using var healthyInvoker = new HttpMessageInvoker(new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)));
        Assert.Equal(0, await ContainerHealthCheck.RunAsync(liveUri, healthyInvoker, cancellationToken: ct));

        using var unhealthyInvoker = new HttpMessageInvoker(new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)));
        Assert.Equal(1, await ContainerHealthCheck.RunAsync(liveUri, unhealthyInvoker, cancellationToken: ct));

        using var throwingInvoker = new HttpMessageInvoker(new StubHandler(_ => throw new HttpRequestException("refused")));
        Assert.Equal(1, await ContainerHealthCheck.RunAsync(liveUri, throwingInvoker, cancellationToken: ct));
    }

    private sealed class StubHandler(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(respond(request));
    }
}
