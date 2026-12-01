using PeerDrop.Server.Extensions;
using PeerDrop.Server.Health;

if (args.Contains("--healthcheck", StringComparer.Ordinal))
{
    return await ContainerHealthCheck.RunFromEnvironmentAsync();
}

var builder = WebApplication.CreateBuilder(args);
if (builder.Environment.IsProduction())
{
    builder.Logging.AddJsonConsole();
}

builder.Services.AddPeerDropServices(builder.Configuration);

var app = builder.Build();
app.UsePeerDropPipeline();
app.MapPeerDropEndpoints();
app.Run();
return 0;

public partial class Program;
